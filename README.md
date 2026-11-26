# tsumeru（ツメル）

A software factory that tunes existing TypeScript apps to a measurable performance target.

tsumeru profiles the best passing version, tries one improvement in a fresh snapshot, and promotes it if the required checks and repeated benchmarks support the change. Each accepted change becomes the starting point for the next attempt. When a separate run confirms the target, tsumeru can publish the verified snapshot to a configured staging environment.

The name combines **TS** (TypeScript) with **詰める** (*tsumeru*, to close the gap).

## Run it

Requires Node.js 24+, npm, Git, and tar on macOS or Linux. For the Codex proposer, install the Codex CLI and sign in with your own account.

```sh
npm ci
npm run build
node dist/cli.js run --repo /path/to/app --config /path/to/trusted/project.json \
  --goal "Reduce GET /items latency while preserving the response"
```

The target must be a Git repository with a root `package.json` and tracked TypeScript source. The initial snapshot comes from `HEAD`. Local changes are recorded in the run log and stay in the original checkout. Use `--target 300` to override the configured target before a run, and `--out /path/to/runs` to override the default output directory, `~/.ai/tsumeru/runs`.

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
- **Proposer** defaults to the model selected by Codex when no `model` is configured. It runs in read-only mode and returns proposed file contents. A custom proposer uses `{"kind":"command","command":["node","/path/to/proposer.mjs"]}`. Its stdin is JSON request data and stdout is `{"hypothesis":"...","edits":[{"path":"src/items.ts","content":"..."}]}`. An empty edit list ends the search.
- **Execution environment** should be dedicated to benchmarking. Snapshots isolate file layout, and the runner removes inherited environment variables except a small runtime allowlist. Evaluation executes the candidate through your commands. Use a disposable VM or a container-backed harness when evaluating untrusted code. The local runner itself does not provide an OS sandbox.

The factory measures the starting version against itself to estimate noise. It then alternates the order of candidate and reference measurements and uses the median paired improvement. The final evaluation starts from clean snapshots and compares the candidate directly with the original commit. If the search budget ends before the target is verified, the best passing snapshot and cumulative patch remain available.

Each proposal request includes the current snapshot's commit and primary measurement, along with the five most recent attempts and their hypotheses, verdicts, and measurements when available.

## Staging releases

Add a `release` object with `command`, `timeoutMs`, and optionally `env`, a list of credential variable names reserved for the release adapter. The release adapter runs in the configuration directory. It reads a JSON request from stdin and writes JSON to stdout.

| Action | Request fields after `action` | Required result |
| --- | --- | --- |
| `inspect` | — | The current deployment `{id, sha256}` |
| `deploy` | `expected`, `deployment`, `artifact` | The deployed identity |
| `verify` | `expected` | `{"healthy":true}` after checking the exact version and application behavior |
| `rollback` | `expected`, `deployment` | The restored identity |

The adapter must atomically compare the active deployment with `expected` before replacing it and verify the artifact digest before publishing. The current artifact format is a Git source archive checked in the final evaluation. A staging environment must have a previous healthy deployment to roll back to. Without a release adapter, the run ends at `target-verified`.

## Evidence and development

`run.json` records the target, parent and candidate commits, decisions, and terminal status. `evaluation.json` contains the paired measurements. `commands.jsonl` contains command output, elapsed time, and exit status. `release.json` records deployment and recovery. `best.patch` records the cumulative change.

Run `npm test` to exercise the CLI against a local HTTP app and staging adapter, including two improvements, a target miss, an invalid response, an unchanged measurement, an unauthorized edit, a failing initial check, an already-met target, and rollback. The current CLI uses configured checks and diagnostics. Automatic OSS profiler selection, cross-process resume, and adapters for hosted deployment platforms are future work.
