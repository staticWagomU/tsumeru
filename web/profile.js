// All bar lengths use a shared zero-based scale. If a long trace is sampled,
// retain both ends and identify each displayed measurement by its stage label.
function drawStageProfile(container, stages, unit, page = "") {
  const points = stages.filter(
    (stage) => Number.isFinite(stage.value) && stage.value >= 0,
  );
  if (!points.length) {
    container.textContent = "測定値の記録はありません。";
    return;
  }
  const maximum = points.reduce((max, point) => Math.max(max, point.value), 1);
  const visible =
    points.length <= 5
      ? points
      : Array.from(
          { length: 5 },
          (_, i) => points[Math.round((i * (points.length - 1)) / 4)],
        );
  const create = (tag, attrs, value) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, val] of Object.entries(attrs))
      element.setAttribute(key, val);
    if (value !== undefined) element.textContent = value;
    return element;
  };
  const height = 72 + visible.length * 34;
  const svg = create("svg", {
    viewBox: `0 0 435 ${height}`,
    "aria-label": "工程別の主指標",
    role: "group",
  });
  const defs = create("defs", {});
  const hatch = create("pattern", {
    id: "ribs",
    width: 7,
    height: 7,
    patternUnits: "userSpaceOnUse",
    patternTransform: "skewX(-38)",
  });
  hatch.append(
    create("path", { d: "M 0 0 V 7", stroke: "#612b14", "stroke-width": 1.7 }),
  );
  defs.append(hatch);
  svg.append(defs);
  for (let i = 0; i <= 12; i++) {
    const x = 64 + i * 23;
    svg.append(
      create("path", {
        d: `M${x} 20 l${(height - 38) * 0.44} ${height - 38}`,
        class: "floor-grid",
      }),
    );
  }
  visible.forEach((point, i) => {
    const x = 68 + 15 * i,
      y = 40 + 34 * i,
      width = (point.value / maximum) * 224;
    const bar = create("a", {
      href: page + "#" + point.id,
      class: "profile-bar",
      "aria-label": point.label + " " + point.value + " " + unit,
    });
    bar.append(
      create("title", {}, point.label + " · " + point.value + " " + unit),
    );
    bar.append(
      create("path", { d: `M${x - 7} ${y + 12} h268`, class: "floor-grid" }),
    );
    const top = `M${x} ${y} l15 -12 h${width} l-15 12 Z`;
    bar.append(
      create("path", { d: top, fill: "#ffbf8b", class: "bar-top" }),
      create("path", { d: top, fill: "url(#ribs)" }),
    );
    bar.append(
      create("path", {
        d: `M${x} ${y} h${width} v10 h-${width} Z`,
        fill: "#241e19",
      }),
    );
    bar.append(
      create("path", {
        d: `M${x + width} ${y} l15 -12 v10 l-15 12 Z`,
        fill: "#62321d",
      }),
    );
    bar.append(
      create(
        "text",
        { x: x - 9, y: y + 5, "text-anchor": "end", class: "profile-label" },
        point.label,
      ),
    );
    bar.append(
      create(
        "text",
        { x: x + width + 19, y: y - 1, class: "profile-value" },
        new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(
          point.value,
        ),
      ),
    );
    svg.append(bar);
  });
  container.replaceChildren(svg);
}
