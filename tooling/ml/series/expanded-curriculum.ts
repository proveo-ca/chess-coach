// SPEC: _spec/ml-expanded-learning.puml
import { emptyCCIntel, parseScFen } from "../../../packages/starchess-core/src";
import { observeMlParent, type MlPlanningContext } from "../../../packages/starchess-ml/src";
import type { Plan } from "../../../packages/starchess-ml/src/search";
import { expandedPool, example, type Example } from "./expanded-examples";

type Lesson = {
  name: string;
  scfen: string;
  target: (plan: Plan) => boolean;
  runner?: "g5" | "g7";
  attacker?: "c3";
};

const lessons: Lesson[] = [
  {
    name: "defendCC",
    scfen: "SCFEN|k7/8/8/8/1q2n3/8/2P1PP1P/7K|1|13|P|G:11:11|Q:w:;b:",
    target: p => p.length === 2 && p[0]?.kind === "stimStep" && p[0].from === "f2" &&
      p[1]?.kind === "classical" && p[1].from === "f3" && p[1].to === "e4",
  },
  {
    name: "avoidMine",
    scfen: "SCFEN|k7/8/8/8/8/8/4P3/4K3|14|33|P|G:22:22|M:w:;b:e3|Q:w:;b:",
    target: p => p.some(a => a.kind === "deploy") && !p.some(a => a.from === "e2"),
  },
  {
    name: "tankLane",
    scfen: "SCFEN|1k6/8/r7/8/8/N3R3/8/4K3|14|33|P|G:22:22|S:e3|Q:w:;b:",
    target: p => p.some(a => a.kind === "spiderMine" && a.timing === "B" && a.from === "a3") &&
      p.some(a => a.kind === "classical" && a.from === "a3"),
  },
  {
    name: "promotionShield", runner: "g7",
    scfen: "SCFEN|3nk3/3pppP1/8/2pppp2/8/4P3/2PP1K2/8|6|33|P|G:11:11|Q:w:;b:",
    target: p => p.some(a => a.kind === "deploy" && a.unit === "p" && a.to === "f8" && a.timing === "B"),
  },
  {
    name: "runnerMine", runner: "g5",
    scfen: "SCFEN|4k3/2ppp1n1/8/3pppPP/8/4P3/2PP1K2/8|5|33|P|G:11:11|Q:w:;b:",
    target: p => p.some(a => a.kind === "spiderMine" && a.timing === "B" && a.from === "g7") &&
      p.some(a => a.kind === "classical" && a.from === "g7"),
  },
  {
    name: "clearLine",
    scfen: "SCFEN|1R6/8/8/8/3k4/3P4/1p6/B6K|14|33|P|G:22:22|Q:w:;b:|S:b8",
    target: p => p.length === 1 && p[0]?.from === "b8" && p[0].to === "b2",
  },
  {
    name: "witnessedAttacker", attacker: "c3",
    scfen: "SCFEN|k7/8/8/8/8/2n5/1P2K3/8|14|23|P|G:22:22|Q:w:;b:",
    target: p => p.length === 1 && p[0]?.kind === "classical" && p[0].from === "b2" && p[0].to === "c3",
  },
];

export function curriculum() {
  const examples: Example[] = [];
  const counts: Record<string, number> = {};
  for (const { scfen, name, target, runner, attacker } of lessons) {
    const snapshot = parseScFen(scfen);
    counts[name] = 0;
    for (const minerals of [1, 2, 3, 4, 5, 6]) {
      const ctx: MlPlanningContext = runner ? {
        side: "b", bank: { w: 4, b: minerals }, ccIntel: { ...emptyCCIntel("w"), dist: [{ square: "e2", p: 1 }] },
        runnerMemory: { turn: snapshot.turn, ourUnits: [], ghosts: [{ seenAt: runner === "g5" ? "g4" : "g6",
          seenTurn: runner === "g5" ? 4 : 6, possible: [runner], confidence: 1 }] },
      } : { side: "w", bank: { w: minerals, b: 4 },
        attackerMemory: attacker ? { turn: snapshot.turn,
          attackers: [{ at: attacker, piece: "n", turn: snapshot.turn - 1 }] } : undefined };
      const pool = expandedPool(snapshot, { ...ctx, observationJson: observeMlParent(snapshot, ctx) });
      if (!pool) continue;
      const targets = pool.plans.flatMap((plan, i) => target(plan) ? [i] : []);
      if (targets.length) {
        examples.push(example(pool, targets));
        counts[name]++;
      }
    }
  }
  return { counts, examples };
}
