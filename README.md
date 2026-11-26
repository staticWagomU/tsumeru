# tsumeru（ツメル）

An autonomous software factory that tunes TypeScript apps to a measurable performance target.

**Status:** Design stage. The CLI and automated deployment flow are planned.

[Design document (Japanese)](docs/design.md)

## How it will work

1. Point tsumeru at an existing TypeScript repository and give it a performance goal, such as reducing API p95 latency from 400 ms to 300 ms at the same request arrival rate.
2. It measures the starting version and fixes the benchmark conditions and functional checks before proposing changes.
3. It profiles the current best version, tests one hypothesis in isolation, and keeps the candidate if the improvement is reproducible and the checks pass. It repeats this process from the latest passing version.
4. Once an independent final run confirms the target and checks the cumulative changes against the starting version, tsumeru deploys the verified artifact to a configured staging environment.
5. If the search budget runs out or the evidence does not support another hypothesis, tsumeru saves the best passing version, measurements, and stop reason.

The name combines **TS** (TypeScript) with **詰める** (*tsumeru*, to close the gap).
