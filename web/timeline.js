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
  return { before, after, gain, unit };
}

function diffView(patch, caption) {
  const figure = node("figure", null, "diff");
  const header = node("figcaption");
  const controls = node("div", null, "diff-controls");
  const filter = node("button", "変更行のみ");
  filter.type = "button";
  filter.setAttribute("aria-pressed", "false");
  filter.onclick = () => {
    const enabled = figure.classList.toggle("filtered");
    filter.setAttribute("aria-pressed", String(enabled));
  };
  const code = node("code");
  let oldLine,
    newLine,
    added = 0,
    removed = 0;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    let style = "meta",
      oldNumber = "",
      newNumber = "";
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      style = "hunk";
    } else if (line.startsWith("diff --git ")) {
      oldLine = undefined;
      style = "file";
    } else if (oldLine !== undefined) {
      if (line.startsWith("+")) {
        style = "add";
        newNumber = newLine++;
        added++;
      } else if (line.startsWith("-")) {
        style = "remove";
        oldNumber = oldLine++;
        removed++;
      } else if (line.startsWith(" ")) {
        style = "context";
        oldNumber = oldLine++;
        newNumber = newLine++;
      }
    }
    const row = node("span", null, "diff-line diff-" + style);
    const numbers = node("span", null, "gutter");
    numbers.setAttribute("aria-hidden", "true");
    numbers.append(node("span", oldNumber), node("span", newNumber));
    row.append(numbers, node("span", line));
    code.append(row);
  }
  const stats = node("span", null, "patch-counts");
  stats.append(node("span", "+" + added), node("span", "−" + removed));
  controls.append(stats);
  if (added || removed) controls.append(filter);
  header.append(node("strong", caption), controls);
  const pre = node("pre");
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", "コード差分");
  pre.append(code);
  figure.append(header, pre);
  return figure;
}

const phaseNames = {
  BASELINE: "Baseline",
  FUZZ: "Fuzz",
  PROPERTIES: "Properties",
  HANDOFF: "Project checks",
  CANDIDATE: "Candidate",
  "FINAL VERIFICATION": "Verification",
  "RUN RESULT": "Result",
};
function phaseName(event) {
  const name = phaseNames[event.kind];
  if (event.kind !== "CANDIDATE") return name;
  return name + " " + event.id.slice("candidate-".length).padStart(2, "0");
}

function inspect(event) {
  const inspector = byId("inspector");
  const head = node("div", null, "inspection-head");
  head.append(node("span", phaseName(event), "phase-tag"));
  if (event.commits) head.append(node("span", event.commits, "stage-commit"));
  const title = node("h2", event.title.replace(/^候補 \d+ · /, ""));
  title.id = "selected-title";
  title.setAttribute("aria-live", "polite");
  inspector.replaceChildren(head, title);
  const result = event.result;
  if (result) {
    const readout = node("div", null, "readout");
    const values = Number.isFinite(result.before)
      ? [
          ["比較元", result.before],
          ["評価対象", result.after],
        ]
      : [["測定値", result.after]];
    for (const [label, value] of values) {
      const cell = node("div", null, "readout-cell");
      cell.append(
        node("span", label),
        node("strong", format.format(value)),
        node("small", result.unit.trim()),
      );
      readout.append(cell);
    }
    if (Number.isFinite(result.gain)) {
      const chip = node(
        "span",
        format.format(Math.abs(result.gain)) +
          "% " +
          (result.gain < 0 ? "悪化" : "改善"),
        "delta",
      );
      chip.classList.toggle("regressed", result.gain < 0);
      readout.append(chip);
    }
    inspector.append(readout);
  }
  if (event.reason) inspector.append(node("p", event.reason, "outcome"));
  for (const comparison of event.differences ?? []) {
    const figure = node("figure", null, "diff evidence");
    figure.append(node("figcaption", comparison.label));
    for (const [label, value] of comparison.rows) {
      const row = node("div", null, "evidence-row");
      row.append(node("span", label), node("code", value));
      figure.append(row);
    }
    inspector.append(figure);
  }
  if (event.patch)
    inspector.append(
      diffView(event.patch, event.fileLabel || "親コミットからの差分"),
    );
  else if (event.patchNote)
    inspector.append(node("p", event.patchNote, "trace-meta"));
}

let activeReport;
function selectStage(id) {
  const events = activeReport.events;
  const selected =
    events.find((event) => event.id === id || (id && event.alias === id)) ??
    events.find((event) => event.kind === "CANDIDATE") ??
    events[0];
  for (const link of byId("changes").querySelectorAll("a")) {
    if (link.hash.slice(1) === selected.id)
      link.setAttribute("aria-current", "step");
    else link.removeAttribute("aria-current");
  }
  for (const bar of byId("profile-plot").querySelectorAll("a")) {
    if (bar.getAttribute("href") === "#" + selected.id)
      bar.setAttribute("aria-current", "step");
    else bar.removeAttribute("aria-current");
  }
  const rail = byId("changes");
  if (rail.scrollWidth > rail.clientWidth) {
    const current = rail.querySelector('[aria-current="step"]');
    rail.scrollLeft +=
      current.getBoundingClientRect().left -
      rail.getBoundingClientRect().left -
      (rail.clientWidth - current.offsetWidth) / 2;
  }
  inspect(selected);
}
function render(report, anchor) {
  activeReport = report;
  byId("run-id").textContent = report.runId.slice(0, 8);
  byId("run-id").title = report.runId;
  byId("run-caption").textContent = report.scenario;
  byId("run-outcome").textContent = report.state;
  byId("event-count").textContent = report.events.length + " stages";
  const measured = report.events.filter((e) => e.result);
  byId("profile-caption").textContent = report.metric;
  drawStageProfile(
    byId("profile-plot"),
    measured.map((e) => ({
      label: phaseName(e),
      value: e.result.after,
      id: e.id,
    })),
    measured[0]?.result.unit.trim() ?? "",
  );
  const list = byId("changes");
  list.replaceChildren();
  for (const event of report.events) {
    const item = node("li");
    const link = node("a");
    link.href = "#" + event.id;
    link.setAttribute("aria-controls", "inspector");
    link.append(node("span", phaseName(event), "rail-name"));
    const metric = event.result;
    if (metric)
      link.append(
        node("span", format.format(metric.after) + metric.unit, "rail-value"),
      );
    link.append(node("small", event.title.replace(/^候補 \d+ · /, "")));
    item.append(link);
    list.append(item);
  }
  selectStage(anchor);
}
addEventListener("hashchange", () => selectStage(location.hash.slice(1)));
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
function eventsFromRun(run, evaluation, patches, { fuzz = [], properties, mutants = [], projectChecks } = {}) {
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
  const addFuzz = (stage, commit, label, source) => {
    for (const record of fuzz.filter(r => r.stage === stage && r.commit === commit)) {
      const verdict = { passed: "全件一致", mismatch: "出力不一致", error: "実行エラー" }[record.status];
      const rows = [["シード", record.seed]];
      if (record.completed != null)
        rows.push(["一致した入力", record.completed + " / " + record.cases + " 件"]);
      if (record.status === "passed") rows.push(["出力の差分", "0 件"]);
      if (record.status === "mismatch") {
        rows.push(["最初の不一致", "ケース " + record.completed + "（0 始まり）"]);
        if (record.difference) {
          rows.push(
            ["比較した項目", record.difference.field],
            ["参照版の値", JSON.stringify(record.difference.expected)],
            ["検証版の値", JSON.stringify(record.difference.actual)],
          );
        } else {
          rows.push(["比較した値", "期待値と実際の値は記録されていません。"]);
        }
      }
      if (record.status === "error") rows.push(["出力の差分", "実行エラーのため判定できません。"]);
      events.push({
        id: "fuzz-" + events.length,
        alias: "fuzz-" + stage + "-" + commit,
        kind: "FUZZ",
        commits: short(commit),
        title: label + "の差分ファジング · " + (verdict ?? record.status),
        reason: record.detail ?? record.reason,
        differences: [{ label: "参照版と検証版の出力比較", rows }],
        ...(source ?? { patchNote: "基点の検証です。改善候補のコード差分は、候補の Fuzz で確認できます。" }),
      });
    }
  };
  if (properties) {
    events.push({
      id: "properties", kind: "PROPERTIES", commits: short(properties.base),
      title: properties.state === "qualified" ? "生成した性質と変異を検証" : "生成テストの検証結果",
      reason: [
        properties.state, `各性質 ${properties.cases} ケース · シード ${properties.seed}`,
        ...(properties.mutants ?? []).map(m => m.property + " / " + m.name + " — " + m.verdict),
        properties.reason,
      ].filter(Boolean).join(" · "),
      patch: patches.get("tests.patch"), fileLabel: ["生成テストのコード差分", properties.path].filter(Boolean).join(" · "),
      differences: (properties.mutants ?? []).flatMap(result => {
        const m = mutants.find(m => m.name === result.name && m.property === result.property);
        if (!m) return [];
        return [{
          label: "変異テスト · " + m.name + " · " + result.verdict,
          rows: [["対象", m.path], ["元のコード", m.find], ["変異", m.replace]],
        }];
      }),
    });
  }
  addFuzz("baseline", run.base?.commit, "基点");
  const base = evaluation.comparisons.find((c) => c.stage === "baseline");
  events.push({
    id: "baseline",
    kind: "BASELINE",
    title: "基点の検証",
    commits: short(run.base?.commit),
    result: base && measurement(undefined, base.primary, undefined, metricUnit),
    reason: [
      run.original?.commit && "実行開始時のソース " + short(run.original.commit),
      run.original?.commit && run.original.commit !== run.base?.commit && "生成テストを加えた基点 " + short(run.base?.commit),
      base ? undefined : "基点の測定記録はありません。",
    ].filter(Boolean).join(" · "),
  });
  for (const trial of run.trials) {
    const candidate = evaluation.comparisons.find(
      (c) => c.stage === "candidate" && c.number === trial.number,
    );
    const final = evaluation.comparisons.find(
      (c) => c.stage === "final" && c.number === trial.number,
    );
    const patch = patches.get(trial.patchFile);
    const source = {
      patch,
      fileLabel: `候補 ${trial.number} のコード差分 · ${short(trial.parent)} → ${short(trial.artifact?.commit)}`,
      patchNote: "この候補のコード差分は保存されていません。",
    };
    const verdict = run.search && trial.state === "verified" ? "独立検証で改善を確認" : verdicts[trial.state];
    events.push({
      id: "candidate-" + trial.number,
      kind: "CANDIDATE",
      title: `候補 ${trial.number} · ${trial.state === "no-hypothesis" ? verdict : (trial.hypothesis ?? verdict ?? trial.state)}`,
      result: pairResult(candidate),
      reason: [trial.area, trial.state === "no-hypothesis" ? trial.hypothesis : verdict ?? trial.state, trial.reason]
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
    addFuzz("candidate", trial.artifact?.commit, "候補 " + trial.number, source);
    addFuzz("final", trial.artifact?.commit, "候補 " + trial.number + " 最終版", source);
    if (final)
      events.push({
        id: "final-" + trial.number,
        kind: "FINAL VERIFICATION",
        title: `候補 ${trial.number} を基点と再比較`,
        result: pairResult(final),
        commits: short(final.reference) + " → " + short(final.candidate),
        reason: trial.reason ?? verdict,
        ...source,
      });
  }
  events.push({
    id: "outcome",
    kind: "RUN RESULT",
    title: run.state,
    reason: [run.reason, ...(run.search?.areas ?? []).map(a => a.name + " — " + (a.stop ?? "探索未完了"))].filter(Boolean).join(" · "),
  });
  if (projectChecks) {
    events.push({
      id: "project-checks", kind: "HANDOFF", title: "採用版のプロジェクト検証",
      commits: short(projectChecks.commit),
      reason: [...projectChecks.checks.map(c => c.name + " · " + c.result), projectChecks.note].filter(Boolean).join(" / "),
    });
  }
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
    const fuzzFile = files.get("fuzz.jsonl");
    const fuzz = fuzzFile ? (await fuzzFile.text()).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : [];
    const propertiesFile = files.get("test-generation.json");
    const properties = propertiesFile && JSON.parse(await propertiesFile.text());
    if (files.has("tests.patch")) patches.set("tests.patch", await files.get("tests.patch").text());
    const checkFile = files.get("project-verification.json");
    const projectChecks = checkFile && JSON.parse(await checkFile.text());
    const plan = files.get("test-plan.json");
    const mutants = plan ? JSON.parse(await plan.text()).mutants : [];
    const events = eventsFromRun(run, evaluation, patches, { fuzz, properties, mutants, projectChecks });
    if (location.hash)
      history.replaceState(null, "", location.pathname + location.search);
    render({ ...run, events });
    byId("import-status").textContent = "";
  } catch (error) {
    byId("import-status").textContent =
      "読み込みに失敗しました。 " + error.message;
  } finally {
    open.disabled = false;
  }
};
