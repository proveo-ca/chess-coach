// SPEC: _spec/ml-expanded-learning.puml
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { mulberry32 } from "../../../packages/starchess-core/src";
import frozen from "../../../packages/starchess-ml/src/frozen-model.json";
import { decodeFrozenWeights, decodePolicyBytes } from "../../../packages/starchess-ml/src/model";
import { EXPANDED_PROPOSAL_COUNT } from "../../../packages/starchess-ml/src/proposals";
import { Ranker } from "../ranker";
import { curriculum } from "./expanded-curriculum";
import { expandedPool, example, project, projectedBest, projectionWindows } from "./expanded-examples";
import { fitVariants, measure } from "./expanded-fit";
import { samples } from "./expanded-training";
import { snapshotContext } from "./panel";

function opening() {
  const session = openGame(initializeGame()).session;
  return expandedPool(session.snapshot, snapshotContext(session, "w", mulberry32(33)))!;
}

test("the teacher keeps all tied best plans and omits invalid or uninformative projections", () => {
  expect(projectedBest([null, -4, 2, 2 - 1e-10, -1])).toEqual([2, 3]);
  expect(projectedBest([null, 4, 4])).toEqual([]);
  expect(projectedBest([null, 1])).toEqual([]);
  expect(projectedBest([])).toEqual([]);
  expect(() => projectedBest([0, NaN])).toThrow("Invalid projection");
  expect([...projectionWindows(16)]).toEqual([2, 6, 10, 14]);
  expect([...projectionWindows(2)]).toEqual([0, 1]);
  expect([...projectionWindows(0)]).toEqual([]);
});

test("missing decisions count against coverage without injecting an answer", () => {
  const pool = opening();
  expect(pool.plans).toHaveLength(EXPANDED_PROPOSAL_COUNT);
  expect(new Set(pool.plans.map(planKey)).size).toBe(pool.plans.length);
  const unreachable = example(pool, []);
  const actual = example(pool, [0]);
  const held = [unreachable, actual];
  expect(samples(held)).toHaveLength(1);
  expect(measure(decodeFrozenWeights(frozen), held)).toMatchObject({ decisions: 2, covered: 1, strategic: 1 });
  const tied = example(pool, [6, 7]);
  expect(measure(new Ranker(), [tied])).toMatchObject({
    proposed: 0, dropped: 1, top4: 0, retention: { adaptive: 1, adaptiveSlots: 8 },
  });
});

test("all seven lessons have natural targets and mines stay on the defended file before the hop", () => {
  const { counts, examples } = curriculum();
  expect(counts).toEqual({ defendCC: 6, avoidMine: 6, tankLane: 6, promotionShield: 6, runnerMine: 6, clearLine: 6,
    witnessedAttacker: 6 });
  for (const [index, item] of examples.entries()) {
    expect(item.targets.length).toBeGreaterThan(0);
    expect(item.targets.every(i => item.keys[i] !== undefined)).toBe(true);
    const name = Object.keys(counts)[Math.floor(index / 6)];
    const at = name === "runnerMine" ? "g7" : name === "tankLane" ? "a3" : undefined;
    if (!at) continue;
    for (const i of item.targets) {
      const actions = (JSON.parse(item.keys[i]!) as string[]).map(key => JSON.parse(key) as string[]);
      expect(actions.some(([kind, timing, , from]) => kind === "spiderMine" && timing === "B" && from === at)).toBe(true);
      expect(actions.some(([kind, , , from]) => kind === "classical" && from === at)).toBe(true);
    }
  }
}, 60_000);

test("all four ablations reproduce their tensors despite changed validation labels", () => {
  const pool = opening();
  const targets = project(pool);
  expect(targets).toEqual(project(opening()));
  const first = example(pool, [0]);
  const projected = example(pool, targets.length ? targets : [1]);
  const tactical = example(pool, [32]);
  const run = (label: number) => {
    const hashes: Record<string, string> = {};
    const result = fitVariants(
      { human: [first], teacher: [projected], curriculum: [tactical] },
      { human: [example(pool, [label])], teacher: [projected] },
      (name, bytes) => {
        expect(bytes.length).toBe(681472);
        expect(decodePolicyBytes(bytes).output.every(Number.isFinite)).toBe(true);
        hashes[name] = createHash("sha256").update(bytes).digest("hex");
      },
      () => {},
    );
    expect(result.frozenPolicy).toBe(frozen.policyId);
    expect(Object.keys(hashes)).toEqual(["human", "teacher", "curriculum", "combined"]);
    return hashes;
  };
  const hashes = run(1);
  expect(new Set(Object.values(hashes)).size).toBe(4);
  expect(run(151)).toEqual(hashes);
}, 60_000);
