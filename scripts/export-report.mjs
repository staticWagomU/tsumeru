// Export portable, linked pages from one or more local run directories.
import { readFile, rename, writeFile, mkdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, project: { type: "string" } },
});
if (!values.out || !positionals.length)
  throw new Error(
    "Usage: node scripts/export-report.mjs --out DIR [--project NAME] RUN_DIR [OLDER_RUN_DIR ...]",
  );
const web = fileURLToPath(new URL("../web/", import.meta.url));
const asset = (name) => readFile(join(web, name), "utf8");
async function optional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
async function bundle(dir) {
  const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  const evaluation = JSON.parse(
    (await optional(join(dir, "evaluation.json"))) ?? '{"comparisons":[]}',
  );
  const patches = {};
  for (const t of run.trials) {
    if (t.patchFile === `candidate-${t.number}.patch`)
      patches[t.patchFile] = await optional(join(dir, t.patchFile));
  }
  patches["tests.patch"] = await optional(join(dir, "tests.patch"));
  const projectChecks = await optional(join(dir, "project-verification.json"));
  const properties = await optional(join(dir, "test-generation.json"));
  const plan = await optional(join(dir, "test-plan.json"));
  const fuzz = await optional(join(dir, "fuzz.jsonl"));
  const display = Object.fromEntries(
    ["runId", "state", "reason", "scenario", "metric", "target", "search"].map(
      (k) => [k, run[k]],
    ),
  );
  for (const key of ["original", "base", "best"])
    if (run[key]) display[key] = { commit: run[key].commit };
  display.trials = run.trials.map((t) => ({
    ...Object.fromEntries(
      [
        "number",
        "area",
        "state",
        "reason",
        "parent",
        "hypothesis",
        "changedFiles",
        "patchFile",
      ].map((k) => [k, t[k]]),
    ),
    artifact: t.artifact && { commit: t.artifact.commit },
  }));
  return {
    run: display,
    evaluation,
    patches,
    verification: {
      properties: properties && JSON.parse(properties),
      mutants: plan ? JSON.parse(plan).mutants : [],
      projectChecks: projectChecks && JSON.parse(projectChecks),
      fuzz: fuzz
        ? fuzz
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
    },
  };
}
const reports = await Promise.all(positionals.map(bundle));
const data = JSON.stringify({
  project: values.project ?? basename(resolve(values.out)),
  reports,
}).replaceAll("<", "\\u003c");
const shared =
  `const archive = ${data};\n` + (await asset("report-navigation.js"));
async function page(template, scripts) {
  let html = await asset(template);
  for (const m of [
    ...html.matchAll(/<link rel="stylesheet" href="([^"]+)"\s*\/?>/g),
  ])
    html = html.replace(m[0], () => "<style>" + styles.get(m[1]) + "</style>");
  html = html.replace(/\s*<script defer src="[^"]+"><\/script>/g, "");
  return html.replace(
    "</body>",
    () => "<script>" + scripts + "<" + "/script>\n</body>",
  );
}
const styles = new Map(
  await Promise.all(
    ["style.css", "timeline.css", "report.css"].map(async (s) => [
      s,
      await asset(s),
    ]),
  ),
);
const historySelect =
  '<label class="history-label">実行履歴 <select id="history-runs" class="open-run" aria-label="表示する実行"></select></label>';
const timelineCode = (await asset("timeline.js")).replace(
  "render(demo(), location.hash.slice(1));",
  () => `
const selected = initReportNavigation();
render({...selected.run, events:eventsFromRun(selected.run, selected.evaluation, new Map(Object.entries(selected.patches)), selected.verification)}, location.hash.slice(1) || "baseline");
`,
);
const timeline = (
  await page(
    "timeline.html",
    shared + "\n" + (await asset("profile.js")) + "\n" + timelineCode,
  )
)
  .replace(
    '<div class="trace-tools">',
    '<div class="trace-tools">' + historySelect,
  )
  .replace('id="open-run"', 'id="open-run" hidden style="display:none"');
const overview = await page(
  "run-overview.html",
  shared + "\n" + (await asset("run-overview.js")),
);
await mkdir(values.out, { recursive: true });
for (const [name, html] of [
  ["index.html", overview],
  ["timeline.html", timeline],
]) {
  const target = join(values.out, name),
    temp = target + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, html, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}
