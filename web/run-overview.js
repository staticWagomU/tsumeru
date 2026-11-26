const { run, evaluation, verification } = initReportNavigation();
const at = (id) => document.getElementById(id);
const fmt = (n) =>
  Number.isFinite(n)
    ? n.toLocaleString("ja-JP", { maximumFractionDigits: 2 })
    : "—";
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const el = (tag, text, css) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (css) node.className = css;
  return node;
};
const timeline = (stage) => reportLink("timeline.html", run.runId, stage);
const trialState = {
  verified: "採用",
  promoted: "次の基点",
  rejected: "棄却",
  "no-hypothesis": "追加仮説なし",
  "evaluation-error": "検証エラー",
};
const stateName = {
  "search-exhausted": "探索完了",
  "search-plateau": "改善が頭打ち",
  "target-verified": "目標達成",
  "search-incomplete": "探索未完了",
  exploring: "探索中",
  "final-verification": "最終検証中",
  "insufficient-verification": "検証不足",
  published: "公開済み",
};
const accepted = run.trials.filter((t) => t.state === "verified");
const base = evaluation.comparisons.find((c) => c.stage === "baseline");
const best = evaluation.comparisons.findLast(
  (c) => c.stage === "final" && accepted.some((t) => t.number === c.number),
);
const bestStage = best ? "final-" + best.number : "baseline";
at("identity").textContent = archive.project + " / " + run.runId.slice(0, 8);
at("scenario").textContent = run.scenario;
at("source").textContent =
  "開始コミット " +
  (run.original?.commit ?? run.base?.commit ?? "—").slice(0, 12) +
  "  /  " +
  (stateName[run.state] ?? run.state);
at("gain-block").href = timeline(bestStage);
at("gain").textContent = best ? fmt(best.improvementPercent) + "%" : "—";
at("gain-note").textContent = best
  ? "独立した最終比較 · 候補 " + best.number + " ↗"
  : "採用版の比較記録なし";
at("comparison-label").textContent = best
  ? "独立検証の中央値 · 基点 → 採用版"
  : base
    ? "基点の中央値"
    : "基点計測前";
const labels = {
  "convert-game-boy-pocket-palette": "Game Boy Pocket 4色変換",
  "convert-monochrome-floyd-steinberg": "白黒変換・誤差拡散",
  "remove-background-trim-resize-46x13": "背景除去・トリミング・縮小",
  "restore-high-resolution-pixel-grid": "高解像度の格子復元",
};
function operation(label, before, after, unit) {
  const a = el("a", null, "op-row");
  a.href = timeline(bestStage);
  const head = el("div", null, "op-title");
  head.append(
    el("strong", label),
    el(
      "span",
      after == null
        ? fmt(before) + unit
        : fmt(before) + " → " + fmt(after) + unit,
      "op-values",
    ),
  );
  a.append(head);
  const bars = el("div", null, "op-bars");
  bars.setAttribute("aria-hidden", "true");
  for (const n of after == null ? [before] : [before, after]) {
    const bar = el("i");
    bar.style.width =
      (100 * n) / Math.max(before, after ?? 0, Number.EPSILON) + "%";
    bars.append(bar);
  }
  a.append(bars);
  if (before > 0 && after != null)
    a.append(
      el(
        "small",
        fmt(100 * Math.abs(1 - after / before)) +
          "% " +
          (after > before ? "増加" : "短縮"),
      ),
    );
  at("operations").append(a);
}
const pair = best ?? base;
if (pair) {
  const baselineValues = best ? pair.before : pair.after;
  operation(
    run.metric,
    median(baselineValues.map((s) => s.primary)),
    best?.primary,
    /\b(milliseconds|ms)\b/i.test(run.metric) ? " ms" : "",
  );
  for (const key of Object.keys(labels)) {
    if (!baselineValues.every((s) => Number.isFinite(s.secondary?.[key])))
      continue;
    operation(
      labels[key],
      median(baselineValues.map((s) => s.secondary[key])),
      best ? median(best.after.map((s) => s.secondary[key])) : null,
      " ms",
    );
  }
}
function check(label, value, stage) {
  const row = el("a", null, "check-row");
  row.href = timeline(stage);
  row.append(el("span", label), el("strong", value + " ↗", "check-value"));
  at("checks").append(row);
}
if (run.target != null)
  check(
    "性能目標",
    fmt(run.target) +
      (best ? (best.primary <= run.target ? " · 達成" : " · 未達") : ""),
    bestStage,
  );
if (base)
  check("基点同士の測定ばらつき", fmt(base.noisePercent) + "%", "baseline");
const props = verification.properties;
if (props) {
  check(
    "生成テスト",
    props.state === "qualified"
      ? (props.names?.length ?? 0) + "性質 × " + props.cases + "ケース"
      : props.state,
    "properties",
  );
  check(
    "検出した変異",
    props.mutants.filter((m) => m.verdict === "killed").length +
      " / " +
      props.mutants.length,
    "properties",
  );
}
if (verification.fuzz.length) {
  const records = verification.fuzz;
  const f = records.find(r => r.stage === "baseline") ?? records[0];
  const selected = records.find(r => r.status !== "passed") ?? records.at(-1);
  const fuzzStage = r => "fuzz-" + r.stage + "-" + r.commit;
  check(
    "差分ファジング",
    verification.fuzz.filter((r) => r.status === "passed").length +
      " / " +
      verification.fuzz.length +
      "走行合格",
    fuzzStage(selected),
  );
  check(
    "入力コーパス",
    f.cases + "件 · seed " + f.seed,
    fuzzStage(f),
  );
}
for (const c of verification.projectChecks?.checks ?? []) {
  check(c.name, c.result, "project-checks");
}
for (const t of run.trials) {
  const a = el("a", null, "decision-row");
  a.href = timeline("candidate-" + t.number);
  const head = el("div", null, "decision-head");
  head.append(
    el("strong", t.changedFiles?.join(" · ") || t.area || "候補 " + t.number),
    el(
      "span",
      "#" +
        String(t.number).padStart(2, "0") +
        " · " +
        (trialState[t.state] ?? t.state),
    ),
  );
  a.append(head);
  if (t.hypothesis) a.append(el("p", t.hypothesis, "hypothesis"));
  if (t.reason) a.append(el("p", t.reason, "ruling"));
  at("decisions").append(a);
}
if (!run.trials.length)
  at("decisions").append(el("p", "記録された候補はありません。"));
at("status").textContent =
  accepted.length +
  "件採用 · " +
  run.trials.filter((t) => t.state === "rejected").length +
  "件棄却";
