// SPEC: _spec/ml-webgpu-policy.puml, _spec/ml-blind-trial.puml
import type { planWithWebPolicy, resilientWebPolicy, WebPolicy } from "@chess-coach/starchess-ml/webgpu";

import { browserScheduler } from "~/adapters/browser";

export function policyBase(path: string, origin: string) {
  const valid = import.meta.env.DEV && !!import.meta.env.VITE_STARC_TRIAL_ID
    ? /^\/starchess\/__trial\/[a-f0-9]{64}\/$/
    : /^\/starchess\/ml-policy\/[a-f0-9]{64}\/$/;
  if (!valid.test(path)) throw new Error("Invalid WebLLM policy URL");
  return new URL(path, origin);
}

type ActivePolicy = {
  planWithWebPolicy: typeof planWithWebPolicy;
  resilientWebPolicy: typeof resilientWebPolicy;
  score: WebPolicy;
  unload: () => Promise<void>;
};

export function warmPolicy(load: () => Promise<ActivePolicy>) {
  let active: Awaited<ReturnType<typeof load>> | undefined;
  let expired = false;
  const cancel = browserScheduler.delay(4000, () => { expired = true; });
  void load().then(policy => {
    if (expired) return policy.unload();
    const score = policy.resilientWebPolicy(policy.score, () => {
      active = undefined;
      void policy.unload().catch(() => {});
    }, 200);
    active = { ...policy, score };
  }).catch(() => {}).finally(cancel);
  return () => active;
}
