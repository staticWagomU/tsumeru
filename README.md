# tsumeru（ツメル）

A software factory that tunes existing TypeScript apps to a measurable performance target.

tsumeru profiles the best passing version, tries one improvement in a fresh snapshot, and promotes it if the required checks and repeated benchmarks support the change. Each accepted change becomes the starting point for the next attempt. It continues looking after the target is reached and can publish the independently verified snapshot to staging once the search finishes.

The name combines **TS** (TypeScript) with **詰める** (*tsumeru*, to close the gap).

[Design document (Japanese)](docs/design.md)

## Run it

Requires Node.js 24+, npm, Git, and tar on macOS or Linux. For the Codex proposer, install the Codex CLI and sign in with your own account.

```sh
npm ci
npm run build
node dist/cli.js run --repo /path/to/app --config /path/to/trusted/project.json \
  --goal "Reduce GET /items latency while preserving the response"
```

The target must be a Git repository with a root `package.json` and tracked TypeScript source. The initial snapshot comes from `HEAD` by default. Set `baselineCommit` in the project configuration to a full Git commit ID to start every run from that exact version. Each run regenerates its configured tests and remeasures the baseline in fresh snapshots. The run record includes both the selected commit and the checkout HEAD. Local changes are recorded in the run log and stay in the original checkout. Use `--target 300` to override the configured target before a run, and `--out /path/to/runs` to override the default output directory, `~/.ai/tsumeru/runs`.

## Continue beyond the target

A normal `tsumeru run` keeps searching the configured scenario after reaching its target. Use `--stop-at-target` for the previous first-target behavior. Existing time and candidate limits still apply. To rotate through multiple areas, add the following field to the project configuration.

```json
"exploration": {
  "areas": ["List rendering", "API serialization", "Database waits"],
  "plateauAttempts": 3,
  "regressionLimits": { "renderMs": 10, "apiMs": 10 }
}
```

The measure command defines the workload. To compare different operations, run them for every version, combine their timings into one fixed primary score, and return their individual timings in `secondary`. Area names guide the proposer. Each regression limit caps the percentage increase in that metric's median relative to the parent and, during independent verification, to the original baseline.

The factory rotates through the areas. Every promotion must improve on its parent, pass a fresh comparison with the original version, and preserve the configured checks. A promotion reopens all areas on the new version. The target controls eligibility for publication. Publication waits until the sweep finishes.

- `search-exhausted` means every area returned no further supported hypothesis on the same version.
- `search-plateau` means at least one area tried the configured number of distinct measured changes without an acceptable gain, and every other area also finished.
- `search-incomplete` means the time or attempt budget ended, or evaluation errors prevented coverage. The last independently verified change is kept in `best.patch`. An incomplete sweep does not publish.

The run record includes the focus and outcome of each attempt, the status of each area on the current version, and the search ending even if a release follows.

## Run dashboard

Open [web/index.html](web/index.html) in a browser. The dashboard includes a saved browser-fixture run from two Colima VMs. Switch between median latency and individual samples, or open the measurement table to inspect paired measurements. Open the improvement timeline to inspect each change and its parent-to-candidate diff. In the timeline, choose **実行フォルダーを開く** and select a CLI run directory to inspect your own hypotheses, measurements, decisions, and patches. New runs write a separate `candidate-N.patch` for each implemented trial, including rejected candidates. Older runs without those patches still show the recorded outcomes. All assets and selected files stay local.

## Project configuration

Place the JSON file and the scripts that define the evaluation outside the target repository. Set `allowedFiles` to the exact application files the proposer can edit. The commands are argv arrays. Evaluation and diagnosis commands run in freshly extracted snapshots, so each command must do its own setup, such as starting the test server and loading fixture data.

```json
{
  "scenario": "GET /items at a fixed request arrival rate",
  "metric": "p95 latency in milliseconds",
  "target": 300,
  "allowedFiles": ["src/items.ts"],
  "checks": [
    { "name": "api-contract", "command": ["node", "/path/to/harness/api-contract.mjs"] }
  ],
  "measure": ["node", "/path/to/harness/measure.mjs"],
  "diagnostics": [
    { "name": "api-profile", "command": ["node", "/path/to/harness/profile.mjs"] }
  ],
  "secondaryMax": { "errorRate": 0, "droppedIterations": 0 },
  "minImprovementPercent": 5,
  "samples": 5,
  "maxCandidates": 8,
  "explorationTimeoutMs": 900000,
  "commandTimeoutMs": 120000,
  "finalTimeoutMs": 300000,
  "proposer": { "kind": "codex" }
}
```

- **Required checks** exit with code zero when the application contract holds. The initial version must pass them too.
- **Measure** writes one JSON object to stdout, for example `{"primary": 375, "secondary": {"errorRate": 0, "droppedIterations": 0}}`. Lower primary values are better. Every sample must include the configured secondary metrics, whose ceilings apply across the whole run.
- **Diagnostics** are optional. Their stdout is available to the proposer and retained in the command log.
- **Proposer** defaults to the model selected by Codex when no `model` is configured. It runs in read-only mode and returns proposed file contents. A custom proposer uses `{"kind":"command","command":["node","/path/to/proposer.mjs"]}`. Its stdin is JSON request data and stdout is `{"hypothesis":"...","edits":[{"path":"src/items.ts","content":"..."}]}`. An empty edit list ends the current area in a sweep, or the run in target mode.
- **Execution environment** should be dedicated to benchmarking. The default `local` runner is for trusted code. Select the Docker runner below to restrict what candidate code can access during checks, measurement, and diagnosis.

The factory measures the starting version against itself to estimate noise. It then alternates the order of candidate and reference measurements and uses the median paired improvement. The final evaluation starts from clean snapshots and compares the candidate directly with the original commit. If the search budget ends before the target is verified, the best passing snapshot and cumulative patch remain available.

Each proposal request includes the current snapshot's commit and primary measurement, along with the five most recent attempts and their hypotheses, verdicts, and measurements when available.

## Isolated evaluation

Add `"runner": {"kind":"docker","image":"sha256:<full local image ID>"}` to the project configuration. Use `docker image inspect <image> --format '{{.Id}}'` to find the full ID. Set `runner.socket` to the absolute path of a different local Docker socket when needed.

Build the image with the project's offline dependencies, evaluation scripts, and tools, along with `sh`, `tar`, and GNU `timeout`. Point `checks`, `measure`, and `diagnostics` at commands inside the image. The image should contain no credentials. Fixture services can communicate over loopback.

Each command runs in a fresh non-root container with external networking disabled, a read-only root filesystem, and limited CPU, memory, and processes. tsumeru streams the snapshot into a disposable workspace without mounting host paths or forwarding host credentials. If Docker is unavailable, the run stops at baseline verification. The proposer and release adapter still use their own execution environments.

### Disposable VMs on Apple silicon

Install Colima and the Docker CLI. Prepare the native evaluation image once and save it with `docker save -o /path/to/evaluation.tar <image>`. Set the runner to:

```json
{
  "kind": "colima",
  "image": "sha256:<full local image ID>",
  "imageArchive": "/path/to/evaluation.tar",
  "startupTimeoutMs": 240000
}
```

tsumeru boots one Colima VM for the search and a new VM with the same resources and image for final verification. It uses the original and candidate snapshots on each VM, one command at a time in separate offline containers. The VMs do not mount host directories or change the active Docker context. VM boot and image loading have their own time budget and are logged in `vm.json`. Measurement scripts can add a `timingsMs` object for build and test setup times alongside the primary application metric.

The CLI disposes of its generated profiles on normal exit and during handled cancellation. After a hard kill, check `vm.json` for the exact generated profile and dispose of that profile with Colima once the interrupted process has exited.

## Staging releases

Add a `release` object with `command`, `timeoutMs`, and optionally `env`, a list of credential variable names reserved for the release adapter. The release adapter runs in the configuration directory. It reads a JSON request from stdin and writes JSON to stdout.

| Action | Request fields after `action` | Required result |
| --- | --- | --- |
| `inspect` | — | The current deployment `{id, sha256}` |
| `deploy` | `expected`, `deployment`, `artifact` | The deployed identity |
| `verify` | `expected` | `{"healthy":true}` after checking the exact version and application behavior |
| `rollback` | `expected`, `deployment` | The restored identity |

The adapter must atomically compare the active deployment with `expected` before replacing it and verify the artifact digest before publishing. Each mutating request must finish synchronously, or `inspect` must settle any request still in flight before reporting the active identity. The current artifact format is a Git source archive checked in the final evaluation. A staging environment must have a previous healthy deployment to roll back to. Without a release adapter, the run ends at `target-verified`.

If the process is killed during a release, invoke recovery on the original host with the original configuration file.

```sh
node dist/cli.js recover --run ~/.ai/tsumeru/runs/RUN_ID --config /path/to/trusted/project.json
```

Recovery checks that the original process and its release adapter have exited. It inspects staging, confirms a healthy release, or rolls back an unhealthy one if staging still serves the recorded deployment. A deployment belonging to another run yields `recovery-conflict` without changes to staging. Retry recovery after a transient adapter error. Run one recovery process per release.

## Evidence and development

`run.json` records the target, parent and candidate commits, decisions, and terminal status. `evaluation.json` contains the paired measurements. `commands.jsonl` contains command output, elapsed time, and exit status. `release.json` records deployment and recovery. `best.patch` records the cumulative change.

Run `npm test` to exercise the CLI against a local HTTP app and staging adapter, including recovery after a real process kill. To include the Docker integration test, build the fixture image and pass its ID to the test runner.

```sh
docker build -t tsumeru-test:local -f test/fixtures/Containerfile test/fixtures
TSUMERU_TEST_DOCKER_IMAGE="$(docker image inspect tsumeru-test:local --format '{{.Id}}')" npm test
```

Set `TSUMERU_TEST_DOCKER_SOCKET` if that test should use a different local socket. The CLI uses configured checks and diagnostics. Automatic OSS profiler selection, resuming candidate exploration, and adapters for hosted deployment platforms are future work.

On an Apple silicon Mac with Colima, an active Docker engine can prepare the optional Chromium fixture. The test itself boots and removes two fresh VMs.

```sh
docker build --provenance=false -t tsumeru-browser-test:local -f test/fixtures/Browser.Containerfile test/fixtures
docker save -o /tmp/tsumeru-browser-image.tar tsumeru-browser-test:local
npm run build
TSUMERU_TEST_VM_IMAGE="$(docker image inspect tsumeru-browser-test:local --format '{{.Id}}')" \
TSUMERU_TEST_VM_ARCHIVE=/tmp/tsumeru-browser-image.tar \
node --test --test-name-pattern 'fresh exploration' test/cli.test.mjs
```

## Generate property-based tests and check their mutation sensitivity

For a registered behavior contract, tsumeru must generate reusable property-based tests, run them on reproducible inputs, and verify that they detect deliberate behavioral faults. Enable this requirement for a project with `testGeneration` in its trusted configuration. The directory must already exist in the baseline checkout.

```json
"testGeneration": {
  "contract": "Scaling preserves the alpha channel, including fully transparent pixels.",
  "directory": "src/image",
  "framework": "node",
  "command": ["node", "--test", "--test-reporter=tap", "{test}"],
  "seed": 42,
  "cases": 128
}
```

Before performance exploration, the configured proposer reads the baseline and writes properties for the contract. Each property draws inputs from a seeded generator. The factory runs the suite on the baseline, then applies each proposed fault independently to a disposable copy of an allowed source file. Each property needs at least one associated mutant. Qualification requires the baseline to pass every property and each mutant to trigger its designated assertion. A surviving mutant, a broken test runner, or an invalid mutation stops adoption. A failure reports the seed and case number for replay. This measures sensitivity to the recorded faults only.

An optional `format` argv runs a trusted formatter on the host before qualification. It reads generated TypeScript on stdin and writes the project-formatted source on stdout.

The factory freezes the qualified tests and runs them on each candidate and again during final verification. The test files are included in the cumulative patch and verified artifact. `tests.patch` contains just the qualified tests. `test-generation.json` records their identities, seed, case count and per-mutant verdicts. `test-plan.json` preserves the exact properties and fault edits for inspection.

Use `tsumeru tests --repo /path/to/app --config /path/to/project.json` to qualify tests separately. For Vitest, use `"framework": "vitest"` and a command that runs the selected test file with console output enabled. Each command runs in a clean snapshot and needs access to the project's test dependencies. Custom proposers receive a `task: "generate-tests"` request and return `imports`, `properties` (name and body), and `mutants` (name, property, path, find and replace).

## Differential fuzz tests

Configure a trusted harness to generate valid inputs for the operation and compare the candidate's behavior with a pinned reference or an independent specification. For example, an image harness can vary dimensions, colors, opacity, and palette modes and compare the output pixels and metadata.

```json
"fuzz": {
  "command": ["node", "/harness/compare-images.mjs", "{seed}", "{cases}"],
  "seed": 20261127,
  "cases": 256
}
```

The baseline, each candidate that passes prior checks, and its independent final verification use the same seed and case count. The harness prints a single JSON object with numeric `seed` and `completed` (the number of matching cases). A full pass exits zero. On the first difference it adds a nonempty `detail` string and exits one. The zero-based failing case index equals `completed`. Replaying the same harness with the recorded seed reproduces that input. Unexpected errors, partial passes and timeouts invalidate the evaluation. Each invocation is recorded in `fuzz.jsonl` and shown in the run timeline.

A mismatch may also include a `difference` object, for example `{"field":"result.data[3]","expected":0,"actual":255}`. Use a scalar JSON value for each side. The timeline shows these observed values separately from the candidate’s source patch. Older records with only a description still display it.

Export a linked, offline Overview and Timeline for real runs. Pass the newest run first, followed by earlier runs to include in the history selector. Both pages preserve the selected run when navigating. Open `index.html` in the output directory to inspect the independently verified gains, operation timings, check results and candidate decisions.

```sh
node scripts/export-report.mjs --out /path/to/report --project MyApp /path/to/latest-run /path/to/earlier-run
```
