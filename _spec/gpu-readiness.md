# Native F64 backends

The default policy scorer and learner configure Burn Flex in F64. The opt-in CUDA build configures CUDA in F64 and propagates device errors. Master initialization constructs the seeded record on CPU Flex for either backend. See [Native F64 backends](gpu-readiness.puml).

The CUDA image recipe uses the `gpu-prepared-llvm` feature, a supported explicit CUDA binding version, and prepared compiler, LLVM, runtime library, and libdevice inputs. The host supplies its CUDA driver. The selected input contract lives with the recipe. See [Native policy runtime images](gpu-build.puml) and [Build inputs](../tooling/runtime/gpu-build-inputs.json).

## Numerical checks

| Layer | Checked behavior |
| --- | --- |
| CPU default build | Model and record round trip, F64 score and SGD, learner/channel behavior, active and inactive finite differences |
| CUDA policy smoke pair | F64 native score and record round trip, direct SGD parameter change |
| CUDA finite differences | Active and inactive ReLU regimes each exercise 2724 sampled coordinates with `eps=1e-6`, `atol=1e-8`, and `rtol=1e-5` |
| CUDA redundant channels | Exact agreement and record reload for learning channels and policy-channel subprocesses |

The six CUDA selectors remain ignored in ordinary tests. CUDA qualification requires execution on the selected target and independently owned runtime cleanup. The local setup uses the browser CPU worker for Level 3 play and uses CPU Flex for native regression. See [ML setup](../ML_SETUP.md) and [GPU owner](gpu-owner.md).
