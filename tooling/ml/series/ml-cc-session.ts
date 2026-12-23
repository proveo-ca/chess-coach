// SPEC: _spec/ml-cc-tracking.puml
import { runLadderGame, type LadderRunnerConfig } from "../../../packages/runtime/src/ladder/runner";
import type { PairedUnit } from "../../../packages/runtime/src/ladder/schedule";
import { beginScTurn, createCanonicalGame, type EndScTurnResult } from "../../../packages/starchess-core/src/engine";
import { advanceMlCc, seedMlCc } from "../../../packages/starchess-ml/src/cc-tracking";

type PanelConfig = LadderRunnerConfig & { openingSource: NonNullable<LadderRunnerConfig["openingSource"]> };

export function runMlLadderGame(unit: PairedUnit, half: 0 | 1, config: PanelConfig, mlIds: readonly string[]) {
  const active = [unit.a, unit.b].filter(id => mlIds.includes(id));
  if (!active.length) return runLadderGame(unit, half, config);

  const opening = config.openingSource.load(unit.seed.seedIndex);
  let previous = opening.prologue.length ? createCanonicalGame().snapshot : opening.session.snapshot;
  const cc = { w: seedMlCc(previous, "w"), b: seedMlCc(previous, "b") };
  function fold(result: EndScTurnResult | null, phase: "opened" | "settled") {
    if (!result) return;
    for (const side of ["w", "b"] as const) cc[side] = advanceMlCc(cc[side], side, result, phase);
  }
  for (const { native, session } of opening.prologue) {
    if (native.kind !== "settled") throw new Error("Expected a settled panel prologue");
    fold(beginScTurn(previous).asResolve, "opened");
    fold(native.value.result, "settled");
    previous = session.snapshot;
  }

  const scripts = { ...config.scripts };
  for (const id of active) {
    const driver = scripts[id]!;
    if (driver.kind !== "snapshot") throw new Error("ML tracking requires a snapshot driver");
    scripts[id] = {
      ...driver,
      plan: (snapshot, context) => driver.plan(snapshot, { ...context, ...cc[context.side] }),
    };
  }
  return runLadderGame(unit, half, {
    ...config, scripts,
    openingSource: { version: config.openingSource.version, load: () => opening },
    onReplayStep(step) {
      if (step.kind === "opened") fold(step.result.asResolve, step.kind);
      if (step.kind === "settled") fold(step.result, step.kind);
      config.onReplayStep?.(step);
    },
  });
}
