const byId = (id) => document.getElementById(id);
const format = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 });
const verdicts = {
  "no-hypothesis": "追加の仮説なし",
  rejected: "不採用",
  promoted: "次の探索の基点に採用",
  verified: "最終検証で目標達成",
  "evaluation-error": "検証エラー",
};
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function median(values) {
  if (!values.length || !values.every(Number.isFinite)) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return (sorted[Math.floor(mid)] + sorted[Math.ceil(mid) - 1]) / 2;
}
function measurement(before, after, gain, unit) {
  if (!Number.isFinite(after)) return undefined;
  const values = [before, after]
    .filter(Number.isFinite)
    .map((v) => format.format(v) + unit);
  const delta = Number.isFinite(gain)
    ? `（${format.format(Math.abs(gain))}% ${gain < 0 ? "悪化" : "改善"}）`
    : "";
  return values.join(" → ") + delta;
}
function diffView(patch, caption) {
  const figure = node("figure", null, "diff");
  figure.append(node("figcaption", caption));
  const pre = node("pre");
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", "コード差分");
  const code = node("code");
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    let style = "";
    if (line.startsWith("@@")) style = "diff-hunk";
    else if (line.startsWith("+") && !line.startsWith("+++ "))
      style = "diff-add";
    else if (line.startsWith("-") && !line.startsWith("--- "))
      style = "diff-remove";
    code.append(node("span", line + "\n", "diff-line " + style));
  }
  pre.append(code);
  figure.append(pre);
  return figure;
}
function render(report, anchor) {
  byId("run-caption").textContent = report.scenario;
  byId("run-outcome").textContent = [
    report.runId,
    report.state,
    report.metric,
  ].join(" · ");
  const list = byId("changes");
  list.replaceChildren();
  const selected =
    report.events.find((e) => e.id === anchor) ??
    report.events.find((e) => e.kind === "CANDIDATE") ??
    report.events[0];
  for (const event of report.events) {
    const item = node("li");
    const details = node("details");
    details.id = event.id;
    details.open = event === selected;
    const summary = node("summary");
    const toggle = node("span", "+", "toggle");
    toggle.setAttribute("aria-hidden", "true");
    summary.append(
      node("span", event.kind, "stage-kicker"),
      node("strong", event.title, "stage-title"),
      toggle,
    );
    const body = node("div", null, "stage-body");
    if (event.result) body.append(node("p", event.result, "reading"));
    if (event.reason) body.append(node("p", event.reason, "outcome"));
    if (event.commits) body.append(node("p", event.commits, "stage-commit"));
    if (event.patch)
      body.append(
        diffView(event.patch, event.fileLabel || "親コミットからの差分"),
      );
    else if (event.patchNote)
      body.append(node("p", event.patchNote, "trace-meta"));
    details.append(summary, body);
    item.append(details);
    list.append(item);
  }
  if (anchor && selected?.id === anchor)
    document.getElementById(anchor).scrollIntoView();
}
function demo() {
  const [base, first, second, final] = snapshot.stages;
  const checks =
    "「Load items」を押し、apple、banana の順に表示されることを Chromium で確認。";
  return {
    ...snapshot,
    scenario: "Browser fixture · リストを読み込んで表示",
    metric: "クリックから描画まで · 目標 65 ms",
    events: [
      {
        id: "baseline",
        kind: "BASELINE",
        title: "リスト表示の基点を計測",
        result: measurement(undefined, base.median, undefined, " ms"),
        reason: "検証用に75 msの待機を2回入れた初期版を計測。",
        commits: base.commit,
      },
      ...[first, second].map((s, i) => ({
        id: "candidate-" + (i + 1),
        kind: "CANDIDATE",
        title: `候補 0${i + 1} · ${s.summary}`,
        result: measurement(median(s.reference), s.median, s.gain, " ms"),
        reason:
          (i === 0
            ? "改善を確認し、次の候補の基点に採用。"
            : "探索で65 msを下回り、最終検証へ。") + checks,
        commits: [base, first][i].commit + " → " + s.commit,
        patch: s.patch,
        fileLabel: "src/items.ts · 親コミットとの差分",
      })),
      {
        id: "final-2",
        kind: "FINAL VERIFICATION",
        title: "新しい VM で候補 02 を初期版と再比較",
        result: measurement(
          median(final.reference),
          final.median,
          final.gain,
          " ms",
        ),
        reason: "目標を達成。公開先の設定がないため検証で終了。",
        commits: base.commit + " → " + final.commit,
      },
    ],
  };
}
function eventsFromRun(run, evaluation, patches) {
  const events = [];
  const metricUnit = /\b(milliseconds|ms)\b/i.test(run.metric) ? " ms" : "";
  const short = (commit) =>
    typeof commit === "string" ? commit.slice(0, 7) : "";
  const pairResult = (c) =>
    c &&
    measurement(
      median(c.before.map((s) => s.primary)),
      c.primary,
      c.improvementPercent,
      metricUnit,
    );
  const base = evaluation.comparisons.find((c) => c.stage === "baseline");
  events.push({
    id: "baseline",
    kind: "BASELINE",
    title: "基点の検証",
    commits: short(run.base?.commit),
    result: base && measurement(undefined, base.primary, undefined, metricUnit),
    reason: base ? undefined : "基点の測定記録はありません。",
  });
  for (const trial of run.trials) {
    const candidate = evaluation.comparisons.find(
      (c) => c.stage === "candidate" && c.number === trial.number,
    );
    const final = evaluation.comparisons.find(
      (c) => c.stage === "final" && c.number === trial.number,
    );
    const patch = patches.get(trial.patchFile);
    events.push({
      id: "candidate-" + trial.number,
      kind: "CANDIDATE",
      title: `候補 ${trial.number} · ${trial.hypothesis ?? verdicts[trial.state] ?? trial.state}`,
      result: pairResult(candidate),
      reason: [verdicts[trial.state] ?? trial.state, trial.reason]
        .filter(Boolean)
        .join(" · "),
      commits: [short(trial.parent), short(trial.artifact?.commit)]
        .filter(Boolean)
        .join(" → "),
      patch,
      fileLabel: trial.changedFiles?.join(", "),
      patchNote: trial.artifact
        ? "この候補の差分ファイルは保存されていません。"
        : "コード変更を記録する前に終了しました。",
    });
    if (final)
      events.push({
        id: "final-" + trial.number,
        kind: "FINAL VERIFICATION",
        title: `候補 ${trial.number} を基点と再比較`,
        result: pairResult(final),
        commits: short(final.reference) + " → " + short(final.candidate),
        reason: trial.reason ?? verdicts[trial.state],
      });
  }
  events.push({
    id: "outcome",
    kind: "RUN RESULT",
    title: run.state,
    reason: run.reason,
  });
  return events;
}
render(demo(), location.hash.slice(1));

const folder = byId("folder");
byId("open-run").onclick = () => folder.click();
folder.onchange = async () => {
  const files = new Map(
    [...folder.files]
      .filter((f) => f.webkitRelativePath.split("/").length === 2)
      .map((f) => [f.name, f]),
  );
  folder.value = "";
  if (!files.size) return;
  const open = byId("open-run");
  open.disabled = true;
  try {
    if (!files.has("run.json"))
      throw new Error("run.json がある実行フォルダーを選んでください。");
    const run = JSON.parse(await files.get("run.json").text());
    const evaluation = files.has("evaluation.json")
      ? JSON.parse(await files.get("evaluation.json").text())
      : { comparisons: [] };
    if (
      typeof run.runId !== "string" ||
      !Array.isArray(run.trials) ||
      !Array.isArray(evaluation.comparisons)
    )
      throw new Error("実行記録の形式を確認してください。");
    const patches = new Map();
    for (const trial of run.trials) {
      const file = files.get(trial.patchFile);
      if (file && trial.patchFile === `candidate-${trial.number}.patch`)
        patches.set(file.name, await file.text());
    }
    const events = eventsFromRun(run, evaluation, patches);
    render({ ...run, events });
    byId("import-status").textContent = "";
  } catch (error) {
    byId("import-status").textContent =
      "読み込みに失敗しました。 " + error.message;
  } finally {
    open.disabled = false;
  }
};
