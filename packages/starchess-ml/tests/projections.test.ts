// SPEC: _spec/ml-live-evaluation.puml
import { expect, test } from "bun:test";
import { initializeGame, openGame } from "../../contracts/src/game-session";
import { comparePlans } from "../src/projections";

const { snapshot: parent, bank } = openGame(initializeGame()).session;
const w = [{ kind: "classical", timing: "C", from: "d2", to: "d4", color: "w" }] as const;
const b = [{ kind: "classical", timing: "C", from: "f7", to: "f5", color: "b" }] as const;
const cases = [{ parent, bank, reply: b, weight: 3 }, { parent, bank, reply: [], weight: 1 }];

test("identical weighted replies explain every point of a simultaneous comparison", () => {
  const saved = JSON.stringify(cases);
  const result = comparePlans("w", [[], w], cases);
  const [base, alternative] = result;
  expect(result).toEqual(comparePlans("w", [[], w], [...cases].reverse()));
  expect(JSON.stringify(cases)).toBe(saved);
  expect(base!.gain).toBe(0);
  expect(alternative!.gain).toBe(alternative!.points - base!.points);
  expect(Math.min(base!.regret, alternative!.regret)).toBe(0);
  expect(Object.values(alternative!.relative).reduce((a, b) => a + b)).toBe(alternative!.gain);
  expect(Object.values(alternative!.changes).reduce((a, b) => a + b)).toBe(alternative!.delta);
  const opposite = comparePlans("b", [b], [{ parent, bank, reply: w, weight: 1 }]);
  expect(comparePlans("w", [w], [cases[0]!])[0]!.points + opposite[0]!.points).toBe(0);
});

test("invalid alternatives cannot win comparisons by omitting a bad scenario", () => {
  const invalid = [{ ...w[0], from: "a1" as const }];
  expect(comparePlans("w", [[], invalid], cases)[1]).toBeNull();
  expect(comparePlans("w", [[], b], cases)[1]).toBeNull();
  expect(() => comparePlans("w", [[]], [{ ...cases[0]!, reply: w }])).toThrow("Incumbent");
  expect(() => comparePlans("w", [invalid], cases)).toThrow("Incumbent");
  expect(() => comparePlans("w", [w], [])).toThrow();
  expect(() => comparePlans("w", [w], [{ ...cases[0]!, weight: 0.5 }])).toThrow();
});
