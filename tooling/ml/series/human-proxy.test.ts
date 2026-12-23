// SPEC: _spec/ml-human-proxy.puml
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initializeGame, openGame } from "../../../packages/contracts/src/game-session";
import { planKey } from "../../../packages/contracts/src/plan";
import { validatePlanAgainstParent } from "../../../packages/runtime/src/ladder/drivers";
import { repositoryScratch } from "../../../packages/runtime/tests/repository-scratch";
import { Ranker } from "../ranker";
import { loadHumanProxy, proxyDriver, proxyPool, saveHumanProxy } from "./human-proxy";

test("a recipient proxy admits both colors and ignores supplied teacher actions", async () => {
  const session = openGame(initializeGame()).session;
  const driver = proxyDriver(new Ranker());
  if (driver.kind !== "recipient") throw new Error("Proxy exposed the full board");
  for (const side of ["w", "b"] as const) {
    const observationJson = JSON.stringify(session.recipients[side].observation);
    const pool = proxyPool(observationJson);
    expect(pool.length).toBeGreaterThan(1);
    expect(new Set(pool.map(p => p.key)).size).toBe(pool.length);
    for (const { plan } of pool) validatePlanAgainstParent(session.snapshot, side, session.bank, plan);
    const context = { observationJson, side, rng: () => 0, budgetMs: 500, clockNs: () => 0n };
    const plan = await driver.plan(context);
    expect(pool.map(row => row.key)).toContain(planKey(plan.actions));
    expect(await driver.plan({ ...context, injectedActions: pool.at(-1)!.plan, rng: () => 0.99 })).toEqual(plan);
    expect(() => driver.plan({ ...context, side: side === "w" ? "b" : "w" })).toThrow("recipient");
  }
});

test("proxy checkpoints bind the source and policy and reject altered or non-finite weights", async () => {
  const path = join(repositoryScratch("human-proxy-"), "proxy.json");
  const weights = new Ranker();
  const sourceSha256 = "a".repeat(64);
  const modelId = saveHumanProxy(path, weights, sourceSha256);
  const loaded = await loadHumanProxy(path);
  expect(loaded.modelId).toBe(modelId);
  expect(loaded.sourceSha256).toBe(sourceSha256);
  expect(loaded.weights.actionWeights).toEqual(weights.actionWeights);
  const saved = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...saved, sourceSha256: "b".repeat(64) }));
  await expect(loadHumanProxy(path)).rejects.toThrow("identity");
  writeFileSync(path, JSON.stringify({ ...saved, policyF64le: "AAAA" }));
  await expect(loadHumanProxy(path)).rejects.toThrow("identity");
  weights.output[0] = NaN;
  expect(() => saveHumanProxy(path, weights, sourceSha256)).toThrow("weight");
});
