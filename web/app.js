const el = (id) => document.getElementById(id);
const { stages } = snapshot;
const final = stages.at(-1);
const names = [
  "基点を計測",
  "候補 01 を採用",
  "候補 02 が目標到達",
  "独立環境で再検証",
];
const icons = {
  clock: '<circle cx="10" cy="10" r="7"/><path d="M10 5v5l3 2"/>',
  pulse: '<path d="M1 11h4l3-7 4 12 3-7h4"/>',
  gain: '<path d="m2 5 6 6 4-4 6 7m-5 0h5V9"/>',
  target: '<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3"/>',
};
el("run-short").textContent = snapshot.runId.slice(0, 8);
const metrics = [
  ["基点の応答時間", stages[0].median, "ms", "探索開始時の中央値", "clock"],
  ["最終応答時間", final.median, "ms", "独立した VM で再計測", "pulse"],
  ["改善率", final.gain, "%", "最終検証のペア比較", "gain"],
  ["目標応答時間", snapshot.target, "ms", "候補作成前に固定", "target"],
];
el("metrics").innerHTML = metrics
  .map(
    ([label, value, unit, caption, icon]) =>
      `<article class="metric ${icon === "gain" ? "highlight" : ""}"><header>${label}<svg viewBox="0 0 20 20" aria-hidden="true">${icons[icon]}</svg></header><strong>${value}<small>${unit}</small></strong><p>${caption}</p></article>`,
  )
  .join("");
el("timeline").innerHTML = stages
  .map(
    (stage, i) =>
      `<li><span class="dot" aria-hidden="true">${i === 3 ? "✓" : "·"}</span><div><h3><a href="timeline.html#${["baseline", "candidate-1", "candidate-2", "final-2"][i]}">${names[i]}</a></h3><p>${stage.summary ?? stage.commit}</p></div><strong>${stage.median} ms</strong></li>`,
  )
  .join("");
el("vms").innerHTML = snapshot.vms
  .map(
    (vm) =>
      `<article class="vm"><strong>${vm.phase === "final" ? "最終検証" : "探索"} VM</strong><em>破棄済み</em><p>起動 ${(vm.bootMs / 1000).toFixed(1)} s · イメージ読込 ${(vm.imageLoadMs / 1000).toFixed(1)} s</p></article>`,
  )
  .join("");
el("data-content").innerHTML =
  `<table><caption>クリックから描画までの時間（ms）</caption><thead><tr><th>工程</th><th>比較元</th><th>評価対象</th></tr></thead><tbody>${stages.map((s) => `<tr><th>${s.name}</th><td>${s.reference.join(" / ")}</td><td>${s.samples.join(" / ")}</td></tr>`).join("")}</tbody></table><p>各工程で3回ずつ交互に測定。改善率はペアごとの改善率の中央値です。検証用アプリで目標到達を確認し、公開設定がないため終了しました。</p>`;
const dialog = el("data-dialog");
el("open-data").onclick = () => dialog.showModal();
el("close-data").onclick = () => dialog.close();

let showSamples = false;
function drawPlot() {
  const width = Math.max(250, el("plot").clientWidth);
  const left = 36,
    right = width - 32,
    top = 17,
    bottom = 157;
  const x = (i) => left + ((right - left) * i) / (stages.length - 1);
  const y = (ms) => bottom - ((bottom - top) * ms) / 200;
  const path = stages
    .map((s, i) => (i ? "L" : "M") + x(i) + " " + y(s.median))
    .join(" ");
  const grid = [0, 50, 100, 150, 200]
    .map(
      (ms) =>
        `<path d="M${left} ${y(ms)} H${right}" stroke="#2a3230" stroke-dasharray="2 4"/><text x="${left - 9}" y="${y(ms) + 3}" text-anchor="end">${ms}</text>`,
    )
    .join("");
  const marks = stages
    .map((s, i) => {
      const dots = showSamples
        ? s.samples
            .map(
              (ms, j) =>
                `<circle cx="${x(i) + (j - 1) * 8}" cy="${y(ms)}" r="3.5" fill="#b4e3ce"><title>${s.name} · #${j + 1}: ${ms} ms</title></circle>`,
            )
            .join("")
        : `<circle cx="${x(i)}" cy="${y(s.median)}" r="4.4" fill="#172018" stroke="#bdf676" stroke-width="2"/><text class="value" x="${x(i) + (i === 0 ? 10 : 0)}" y="${y(s.median) - 11}" text-anchor="middle">${s.median}</text>`;
      const label = width < 410 ? ["Base", "C01", "C02", "Final"][i] : s.name;
      return (
        dots + `<text x="${x(i)}" y="181" text-anchor="middle">${label}</text>`
      );
    })
    .join("");
  el("plot").innerHTML =
    `<svg viewBox="0 0 ${width} 190" role="img" aria-label="応答時間の${showSamples ? "全サンプル" : "中央値"}。基点180.6から最終29.1ミリ秒。"><defs><linearGradient id="under" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#9ed85c" stop-opacity=".19"/><stop offset="1" stop-color="#9ed85c" stop-opacity=".01"/></linearGradient></defs><g font-family="monospace" font-size="10" fill="#a2aca7">${grid}<path d="${path} V${bottom} H${left} Z" fill="url(#under)"/><path d="M${left} ${y(snapshot.target)} H${right}" stroke="#9299ae" stroke-dasharray="5 5"/><path d="${path}" stroke="#bdf676" fill="none" stroke-width="${showSamples ? 1 : 2.4}"/>${marks}</g></svg>`;
}
for (const id of ["median", "samples"]) {
  el(id).onclick = () => {
    showSamples = id === "samples";
    el("median").setAttribute("aria-pressed", String(!showSamples));
    el("samples").setAttribute("aria-pressed", String(showSamples));
    drawPlot();
  };
}
new ResizeObserver(drawPlot).observe(el("plot"));

// A static wireframe landscape, independent from the measured series below it.
function drawTerrain() {
  const canvas = el("terrain");
  const { width: w, height: h } = canvas.getBoundingClientRect();
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  for (let row = 0; row < 56; row++) {
    const z = row / 55;
    ctx.beginPath();
    for (let col = 0; col <= 180; col++) {
      const x = col / 180;
      const peak = (xc, zc, wx, wz) =>
        Math.exp(-(((x - xc) / wx) ** 2 + ((z - zc) / wz) ** 2));
      const shape =
        0.84 * peak(0.55, 0.38, 0.19, 0.32) +
        0.51 * peak(0.82, 0.52, 0.13, 0.29) +
        0.32 * peak(0.25, 0.64, 0.18, 0.28);
      const ripple =
        0.029 * Math.sin(x * 36 + z * 14) * Math.cos(z * 10 - x * 6);
      const py = h * (0.5 + z * 0.56 - shape * 0.52 + ripple);
      if (col === 0) ctx.moveTo(0, py);
      else ctx.lineTo(x * w, py);
    }
    ctx.strokeStyle = `rgba(187,243,129,${0.22 + 0.54 * Math.sin(z * Math.PI)})`;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}
new ResizeObserver(drawTerrain).observe(el("terrain"));
function selectSection() {
  const hash = location.hash || "#overview";
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === hash) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
selectSection();
addEventListener("hashchange", selectSection);
