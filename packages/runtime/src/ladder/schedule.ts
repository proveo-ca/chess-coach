// SPEC: _spec/ladder-runtime.puml

/**
 * Ladder scheduling — pure pairing math.
 */

/** Stable script identifier used across schedule units, records, and ratings. */
export type LadderScriptId = string;

export type LadderSeedPlan = {
  /** Opening prologue seed; 0 is the canonical opening. */
  seedIndex: number;
  /** Whole-game split label — held-out evaluation uses disjoint seed indexes. */
  split: "train" | "heldOut";
};

export type PairedUnit = {
  /** Deterministic identity — stable across reruns of the same schedule call. */
  unitId: string;
  /** Lexicographic order (`a <= b`) so pair identity is colour-independent. */
  a: LadderScriptId;
  b: LadderScriptId;
  /** The single opening both colour halves of this unit play. */
  seed: LadderSeedPlan;
  /** Both colour assignments of the same position — colour luck cancels here. */
  games: readonly [{ colourOfA: "w" }, { colourOfA: "b" }];
};

export type LadderSchedule = {
  version: "chess-coach.ladder-schedule.v1";
  units: readonly PairedUnit[];
};

const fail = (code: string): never => {
  throw new Error(`Ladder schedule: ${code}`);
};

const scriptIdPattern = /^[A-Za-z0-9._:-]{1,64}$/;

/** Pair every two distinct scripts into `games` colour-swapped units. */
export function schedule(
  scripts: readonly LadderScriptId[],
  options: { games: number; seeds: readonly LadderSeedPlan[] },
): LadderSchedule {
  if (!Array.isArray(scripts) || scripts.length < 2) fail("SCRIPTS");
  if (scripts.some((id) => typeof id !== "string" || !scriptIdPattern.test(id))) fail("SCRIPT_ID");
  if (new Set(scripts).size !== scripts.length) fail("SCRIPT_DUPLICATE");
  if (!Number.isSafeInteger(options.games) || options.games < 1) fail("GAMES");
  if (!Array.isArray(options.seeds) || options.seeds.length === 0) fail("SEEDS");
  for (const seed of options.seeds) {
    if (!seed || !Number.isSafeInteger(seed.seedIndex) || seed.seedIndex < 0) fail("SEED");
    if (seed.split !== "train" && seed.split !== "heldOut") fail("SEED_SPLIT");
  }
  const seedIndexes = new Set<number>();
  for (const seed of options.seeds) {
    if (seedIndexes.has(seed.seedIndex)) fail("SEED_INDEX_OVERLAP");
    seedIndexes.add(seed.seedIndex);
  }
  // Replaying identical positions inside one pair adds noise, not information.
  if (options.games > options.seeds.length) fail("GAMES_EXCEED_SEEDS");

  const ordered = [...scripts].sort();
  const units: PairedUnit[] = [];
  let unitOrdinal = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      const a = ordered[i]!;
      const b = ordered[j]!;
      for (let unit = 0; unit < options.games; unit += 1) {
        // Pair p, unit u takes seeds[(p*games + u) % seeds.length]; the global
        // ordinal equals p*games + u because pairs are enumerated in order.
        const seed = options.seeds[unitOrdinal % options.seeds.length]!;
        units.push({
          unitId: `ladder:u:${unitOrdinal}:${a}|${b}:s${seed.seedIndex}`,
          a,
          b,
          seed,
          games: [{ colourOfA: "w" }, { colourOfA: "b" }],
        });
        unitOrdinal += 1;
      }
    }
  }
  return { version: "chess-coach.ladder-schedule.v1", units };
}
