// SPEC: _spec/ladder-gate.puml
// One-shot diagnostic receipt: is the strategic teacher's committed plan
// present in the ML enumerated action set at the canonical opening? Prints
// the exact/family comparison for the inject-vs-redefine coverage decision.
// Read-only; no game state is mutated.
import { initializeGame, openGame } from "../../packages/contracts/src/game-session";
import { enumerateCandidates } from "../../packages/policy/src/index";
import { familyKey, planKey } from "../../packages/runtime/src/ladder/coverage";
import { strategicDriver } from "../../packages/runtime/src/ladder/strategic-script";
import {
  seedAttackerMemory,
  seedCcIntelForOpening,
  seedKvsForOpening,
  seedRunnerMemory,
} from "../../packages/starchess-core/src/index";

const side = "w" as const;
const opened = openGame(initializeGame());
const observationJson = JSON.stringify(opened.session.recipients[side].observation);
const enumerated = enumerateCandidates(observationJson);
const keys = enumerated.candidates.map((candidate) => planKey(candidate.actions));

const teacher = await strategicDriver.plan(structuredClone(opened.session.snapshot), {
  side,
  storedFor: opened.session.bank[side],
  bank: opened.session.bank,
  kvs: seedKvsForOpening(opened.session.snapshot).perSide[side],
  ccIntel: seedCcIntelForOpening().perSide[side],
  runnerMemory: seedRunnerMemory().perSide[side],
  attackerMemory: seedAttackerMemory().perSide[side],
  movetimeMs: 0,
  rng: () => 0.5,
});

const teacherKey = planKey(teacher.actions);
const teacherFamily = familyKey(teacher.actions);
const exactIndex = keys.indexOf(teacherKey);
const familyMatches = enumerated.candidates.filter(
  (candidate) => familyKey(candidate.actions) === teacherFamily,
);

console.log(
  JSON.stringify(
    {
      scope: "CANONICAL_OPENING_TEACHER_COVERAGE",
      candidates: enumerated.candidates.length,
      stopReason: enumerated.stopReason,
      teacherActions: teacher.actions,
      teacherKey,
      teacherFamily,
      exactIndex,
      familyMatchCount: familyMatches.length,
      familyExample: familyMatches[0]?.actions ?? null,
    },
    null,
    2,
  ),
);
