// Bounded debug: sweep ALL 40 predeclared train seeds (100..139) through the
// harvest after the engine-admission fix; find any remaining admission failure.
import { harvestBcWindows } from "../../packages/runtime/src/ladder/bc-campaign";

let failures = 0;
for (let seed = 100; seed < 140; seed += 1) {
  try {
    const { report } = await harvestBcWindows({ seeds: [seed], units: 1, maxWindows: 45 });
    process.stdout.write(`seed ${seed}: ok windows=${report.windows} covered=${report.coveredWindows} notCovered=${report.notCoveredWindows}\n`);
  } catch (error) {
    failures += 1;
    process.stdout.write(`seed ${seed}: FAILED ${String(error).slice(0, 160)}\n`);
  }
}
process.stdout.write(`sweep complete: failures=${failures}/40\n`);
