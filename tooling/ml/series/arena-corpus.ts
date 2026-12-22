// SPEC: _spec/ml-live-evaluation.puml, _spec/ml-cc-tracking.puml
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBoundedCorpusFile } from "../../../packages/runtime/src/corpus";
import type { LadderSideDriver } from "../../../packages/runtime/src/ladder/drivers";
import { EXPERIMENT_OPENING_VERSION } from "../../../packages/runtime/src/ladder/openings";
import { decodeLadderGame } from "../../../packages/runtime/src/ladder/record";
import { schedule, type PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { strategicDriver, naiveDriver } from "../../../packages/runtime/src/ladder/strategic-script";
import { mulberry32, type ScFenSnapshot, type ScActionInput } from "../../../packages/starchess-core/src";
import { loadFrozenModel, planMl, TUTORIAL_PLANNING_PROFILE } from "../../../packages/starchess-ml/src";
import { runMlLadderGame } from "./ml-cc-session";
import { tutorialOpeningForSeed } from "./panel";
import { verifyThreeWayPairing } from "./three-way-ladder";
import { loadTrainingCandidate } from "./train-history";

export type ArenaFrame = {
  snapshot: ScFenSnapshot;
  bank: Record<"w" | "b", number>;
  w: readonly ScActionInput[];
  b: readonly ScActionInput[];
};
export type CorpusGame = {
  id: string; seed: number; winner: "w" | "b" | null; frames: ArenaFrame[]; digest: string;
};
const read = async (file: string) => new TextDecoder().decode(await readBoundedCorpusFile(file, 8 * 1024 * 1024));

export async function reconstructLeague(league: string, candidate: string, out: string, shard: number, count: number) {
  const manifest = JSON.parse(await read(join(league, "manifest.json")));
  const units: PairedUnit[] = manifest.units;
  assert(Array.isArray(manifest.openings) && manifest.openings.length > 0 && manifest.openings.length <= 512);
  const seeds = manifest.openings.map(({ seedIndex, identity }: { seedIndex: number; identity: string }) => {
    assert(typeof identity === "string" && /^[a-f0-9]{64}$/.test(identity));
    return { seedIndex, split: "heldOut" as const };
  });
  assert.deepEqual(units, schedule(["frozen", "contender", "naive", "strategic"], { games: seeds.length, seeds }).units);
  const models = { frozen: loadFrozenModel(), contender: await loadTrainingCandidate(candidate) };
  assert.deepEqual(manifest.modelIds, { frozen: models.frozen.modelId, contender: models.contender.modelId });
  assert.deepEqual(manifest.profile, TUTORIAL_PLANNING_PROFILE);
  assert(Number.isInteger(manifest.workers) && manifest.workers > 0 && manifest.workers <= 32);
  const games = (await Promise.all(Array.from({ length: manifest.workers }, (_, i) =>
    read(join(league, "arena-" + i + ".jsonl"))))).flatMap(raw => raw.trim().split("\n").map(decodeLadderGame));
  verifyThreeWayPairing(units, games);
  const expected = new Map(games.map(g => [g.recordId, g]));
  const file = join(out, "verified-" + shard + ".jsonl");
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  const bySeed = new Map<number, ReturnType<typeof tutorialOpeningForSeed>>();
  for (let i = shard; i < units.length; i += count) {
    const unit = units[i]!;
    const index = unit.seed.seedIndex;
    if (!bySeed.has(index)) bySeed.set(index, tutorialOpeningForSeed(index));
    const entry = bySeed.get(index)!;
    assert(manifest.openings.some((o: typeof entry) => o.seedIndex === index && o.identity === entry.identity));
    const seed = Number.parseInt(entry.identity.slice(0, 8), 16);
    for (const half of [0, 1] as const) {
      const frames: ArenaFrame[] = [];
      const driver = (scriptId: string): LadderSideDriver => ({
        scriptId, kind: "snapshot", recipientObservation: true,
        async plan(snapshot, ctx) {
          const context = { ...ctx, rng: mulberry32(seed ^ snapshot.turn) };
          const plan = async () => {
            if (scriptId === "contender" || scriptId === "frozen") {
              return planMl(snapshot, context, models[scriptId], TUTORIAL_PLANNING_PROFILE);
            }
            assert(scriptId === "naive" || scriptId === "strategic");
            const base = scriptId === "naive" ? naiveDriver : strategicDriver;
            assert(base.kind === "snapshot");
            return (await base.plan(snapshot, context)).actions;
          };
          const actions = await plan();
          if (ctx.side === "w") frames.push({ snapshot, bank: ctx.bank, w: actions, b: [] });
          else frames.at(-1)!.b = actions;
          return { actions };
        },
      });
      const actual = await runMlLadderGame(unit, half, {
        scripts: { [unit.a]: driver(unit.a), [unit.b]: driver(unit.b) },
        openingSource: { version: EXPERIMENT_OPENING_VERSION, load: () => entry.opening },
      }, Object.keys(models));
      const prior = expected.get(actual.recordId)!;
      assert(prior.outcome && actual.outcome && !prior.usedFallback && !actual.usedFallback);
      assert.deepEqual(actual.integrity, prior.integrity, actual.recordId);
      assert.deepEqual(actual.outcome, prior.outcome, actual.recordId);
      assert.equal(actual.windows, frames.length);
      const digest = actual.integrity.historyTailDigest;
      assert(digest);
      const game: CorpusGame = { id: actual.recordId, seed: index, winner: actual.outcome.winner, frames, digest };
      appendFileSync(file, JSON.stringify(game) + "\n");
    }
  }
}

if (import.meta.main) {
  const [league, candidate, out, shard, count] = Bun.argv.slice(2);
  assert(league && candidate, "Expected league directory and trained candidate path");
  if (out) {
    assert(count && shard && Number.isSafeInteger(+count) && +count > 0 && +count <= 16 &&
      Number.isSafeInteger(+shard) && +shard >= 0 && +shard < +count);
    await reconstructLeague(league, candidate, out, Number(shard), Number(count));
  } else {
    const cache = join(import.meta.dir, "../../../.cache/ml");
    mkdirSync(cache, { recursive: true });
    const directory = mkdtempSync(join(cache, "verified-league-"));
    console.log("Reconstructing league", directory);
    const n = 8;
    const workers = Array.from({ length: n }, (_, i) => Bun.spawn(
      [process.execPath, import.meta.path, league, candidate, directory, String(i), String(n)],
      { stdout: "inherit", stderr: "inherit" }));
    assert((await Promise.all(workers.map(w => w.exited))).every(code => code === 0));
    const manifest = JSON.parse(await read(join(league, "manifest.json")));
    const digests = await Promise.all(workers.map(async (_, i) => createHash("sha256")
      .update(await readBoundedCorpusFile(join(directory, "verified-" + i + ".jsonl"), 64 * 1024 * 1024)).digest("hex")));
    writeFileSync(join(directory, "complete.json"), JSON.stringify({
      revision: manifest.revision, models: manifest.modelIds, games: manifest.units.length * 2, shards: n, digests,
    }), { flag: "wx" });
  }
}
