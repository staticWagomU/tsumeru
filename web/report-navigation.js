function reportLink(page, runId, stage) {
  return (
    page +
    "?run=" +
    encodeURIComponent(runId) +
    (stage ? "#" + encodeURIComponent(stage) : "")
  );
}
function initReportNavigation() {
  const requested = new URLSearchParams(location.search).get("run");
  const selected =
    archive.reports.find((r) => r.run.runId === requested) ??
    archive.reports[0];
  const select = document.getElementById("history-runs");
  for (const { run } of archive.reports) {
    const label =
      (run === archive.reports[0].run ? "最新 · " : "") +
      run.runId.slice(0, 8) +
      " · " +
      run.state;
    select.add(new Option(label, run.runId));
  }
  select.value = selected.run.runId;
  select.onchange = () =>
    location.assign(
      reportLink(
        location.pathname.endsWith("timeline.html")
          ? "timeline.html"
          : "index.html",
        select.value,
      ),
    );
  for (const link of document.querySelectorAll(
    'a[href="index.html"], a[href="timeline.html"]',
  )) {
    link.href = reportLink(link.getAttribute("href"), selected.run.runId);
  }
  document.title = archive.project + " · " + document.title;
  return selected;
}
