// tree.js — D3 collapsible-tree visualization

const NODE_DY = 180; // horizontal gap between depth levels (px)
const NODE_R = 4; // node circle radius
const INITIAL_EXPAND_DEPTH = 3;

const MAX_STATE = 4;
const BOX_W = 148;
const BOX_PAD = 4; // vertical padding inside box (top and bottom)
const NAME_H = 14; // vertical space occupied by the name line
const PROP_H = 12; // vertical space per prop line

const CHAR_W_NODE = 6.6;  // px per char at 11px monospace (node name)
const CHAR_W_EDGE = 4.8;  // px per char at 8px monospace (prop label)
const LABEL_GAP = 8;      // minimum clearance between parent label and prop label

const MAX_EDGE_PROPS = 5;
const EDGE_PROP_H = 10;
const EDGE_FONT = 8;

const C = {
  bg: "#0d1117",
  node: "#61dafb",
  link: "#21262d",
  text: "#c9d1d9",
  propText: "#6e7681",
};

let svg, g, linkGroup, linkLabelGroup, nodeGroup, zoomBehavior, treeLayout, diagonal;
let uid = 0;

// ─── Colour helpers ───────────────────────────────────────────────────────────

const nodeStroke = () => C.node;
const nodeFill = (d) => (d._children?.length ? C.node : C.bg);
const textFill = () => C.text;
const linkColor = () => C.link;

// ─── State helpers ────────────────────────────────────────────────────────────

function getStateItems(data) {
  return (data.stateNames ?? []).slice(0, MAX_STATE);
}

// Vertical space to allocate per node given n state lines.
function nodeDxForState(n) {
  return n > 0 ? NAME_H + n * PROP_H + BOX_PAD * 2 + 14 : 22;
}

// ─── Layout helpers ───────────────────────────────────────────────────────────

function hasKids(d) {
  return d?.children?.length > 0 || d._children?.length > 0;
}

function getRoot(node) {
  let n = node;
  while (n.parent) n = n.parent;
  return n;
}

// ─── Prop label helpers ───────────────────────────────────────────────────────

function getPropLines(link) {
  const all = link.target.data.props ?? [];
  const shown = all.slice(0, MAX_EDGE_PROPS);
  const extra = all.length - shown.length;
  return extra > 0 ? [...shown, `+${extra} more`] : shown;
}

// Returns how many px the child subtree must shift right so the prop label
// on this edge doesn't occlude the parent's node label.
function computeNeededShift(par, child) {
  const lines = getPropLines({ source: par, target: child });
  if (!lines.length) return 0;

  const propWidth = Math.max(...lines.map((l) => l.length)) * CHAR_W_EDGE;

  const rawName = par.data.count > 1
    ? `${par.data.count}× ${par.data.name}`
    : (par.data.name ?? "");
  const displayName = rawName.length > 22 ? rawName.slice(0, 22) + "…" : rawName;
  const hasState = (par.data.stateNames?.length ?? 0) > 0;
  const parentWidth = hasState ? BOX_W : displayName.length * CHAR_W_NODE;
  const parentRight = par.y + NODE_R + 6 + parentWidth;

  const defaultLabelX = child.y - NODE_R - 6; // right edge of label at default pos

  // Only shift when labels are vertically close enough to actually collide
  const propHeight = lines.length * EDGE_PROP_H;
  const vertDist = Math.abs(child.x - par.x);
  if (vertDist >= (propHeight + NAME_H) / 2 + BOX_PAD) return 0;

  if (defaultLabelX - propWidth >= parentRight + LABEL_GAP) return 0;

  // How far right does child need to move so its circle clears the pushed label?
  const pushedLabelX = parentRight + LABEL_GAP + propWidth;
  return Math.max(0, pushedLabelX + NODE_R + LABEL_GAP - child.y);
}

// ─── Public API ───────────────────────────────────────────────────────────────

function initTree() {
  treeLayout = d3.tree().nodeSize([22, NODE_DY]);
  diagonal = d3
    .linkHorizontal()
    .x((d) => d.y)
    .y((d) => d.x);

  zoomBehavior = d3
    .zoom()
    .scaleExtent([0.05, 4])
    .on("zoom", ({ transform }) => g.attr("transform", transform));

  svg = d3.select("#tree").call(zoomBehavior);
  g = svg.append("g");
  linkGroup = g.append("g").attr("fill", "none").attr("stroke-width", 1.5);
  linkLabelGroup = g.append("g");
  nodeGroup = g.append("g");
}

function renderTree(data) {
  linkGroup.selectAll("*").remove();
  linkLabelGroup.selectAll("*").remove();
  nodeGroup.selectAll("*").remove();

  uid = 0;
  const root = d3.hierarchy(data);
  root.x0 = 0;
  root.y0 = 0;
  root.descendants().forEach((d) => {
    d.id = ++uid;
    d._children = d?.children?.length ? d.children : null;
    if (d.depth > INITIAL_EXPAND_DEPTH) d.children = null;
  });
  update(root);
  fitToView();
}

// ─── Internal rendering ───────────────────────────────────────────────────────

function update(source) {
  const DUR = 200;
  const root = getRoot(source);

  // Adapt vertical spacing to the tallest node currently visible.
  let maxP = 0;
  root.each((d) => {
    const n = getStateItems(d.data).length;
    if (n > maxP) maxP = n;
  });
  treeLayout.nodeSize([nodeDxForState(maxP), NODE_DY]);
  treeLayout(root);

  // Shift subtrees right where prop labels would occlude the parent's node label.
  // Breadth-first ensures parent shifts are applied before children are evaluated.
  root.each((d) => {
    if (!d.parent) return;
    const shift = computeNeededShift(d.parent, d);
    if (shift > 0) d.descendants().forEach((desc) => { desc.y += shift; });
  });

  const nodes = root.descendants().reverse();
  const links = root.links();

  // Links
  const link = linkGroup.selectAll("path").data(links, (d) => d.target.id);

  link
    .enter()
    .append("path")
    .attr("d", () => {
      const o = { x: source.x0 ?? source.x, y: source.y0 ?? source.y };
      return diagonal({ source: o, target: o });
    })
    .merge(link)
    .transition()
    .duration(DUR)
    .attr("stroke", (d) => linkColor(d))
    .attr("d", diagonal);

  link
    .exit()
    .transition()
    .duration(DUR)
    .attr("d", () => {
      const o = { x: source.x, y: source.y };
      return diagonal({ source: o, target: o });
    })
    .remove();

  // Link labels (props) — subtree positions already shifted by the pre-pass above,
  // so labels always sit at the default position: just left of the child circle.
  const linkLabel = linkLabelGroup
    .selectAll("g.link-label")
    .data(links, (d) => d.target.id);

  const linkLabelEnter = linkLabel
    .enter()
    .append("g")
    .attr("class", "link-label")
    .attr("transform", () => {
      const sx = source.y0 ?? source.y;
      const sy = source.x0 ?? source.x;
      return `translate(${sx},${sy})`;
    })
    .attr("opacity", 0);

  const linkLabelMerge = linkLabelEnter.merge(linkLabel);

  linkLabelMerge
    .transition()
    .duration(DUR)
    .attr("transform", (d) => `translate(${d.target.y - NODE_R - 6},${d.target.x})`)
    .attr("opacity", 1);

  linkLabelMerge.each(function (d) {
    const lines = getPropLines({ source: d.source, target: d.target });
    const totalH = lines.length * EDGE_PROP_H;
    const g = d3.select(this);
    g.selectAll("text").remove();
    lines.forEach((line, i) => {
      g.append("text")
        .attr("text-anchor", "end")
        .attr("y", -totalH / 2 + i * EDGE_PROP_H + EDGE_FONT)
        .attr("font-size", `${EDGE_FONT}px`)
        .attr("font-family", '"JetBrains Mono", "Fira Code", "Consolas", monospace')
        .attr("fill", C.propText)
        .text(line);
    });
  });

  linkLabel
    .exit()
    .transition()
    .duration(DUR)
    .attr("opacity", 0)
    .remove();

  // Nodes
  const node = nodeGroup.selectAll("g.node").data(nodes, (d) => d.id);

  const nodeEnter = node
    .enter()
    .append("g")
    .attr("class", "node")
    .attr(
      "transform",
      () => `translate(${source.y0 ?? source.y},${source.x0 ?? source.x})`,
    )
    .attr("opacity", 0)
    .style("cursor", (d) => (hasKids(d) ? "pointer" : "default"))
    .on("click", (_, d) => {
      if (!hasKids(d)) return;
      if (d.children) {
        d._children = d.children;
        d.children = null;
      } else {
        d.children = d._children;
        d._children = null;
      }
      update(d);
    });

  nodeEnter.append("circle").attr("r", NODE_R).attr("stroke-width", 1.5);

  const label = nodeEnter
    .append("g")
    .attr("class", "label")
    .attr("transform", `translate(${NODE_R + 6}, 0)`);

  label
    .append("rect")
    .attr("class", "label-box")
    .attr("rx", 3)
    .attr("stroke-width", 1);

  label
    .append("text")
    .attr("class", "label-name")
    .attr("font-size", "11px")
    .attr(
      "font-family",
      '"JetBrains Mono", "Fira Code", "Consolas", monospace',
    );

  label.append("g").attr("class", "label-props");

  const nodeUpdate = node.merge(nodeEnter);

  nodeUpdate
    .transition()
    .duration(DUR)
    .attr("transform", (d) => `translate(${d.y},${d.x})`)
    .attr("opacity", 1);

  nodeUpdate
    .select("circle")
    .attr("fill", (d) => nodeFill(d))
    .attr("stroke", (d) => nodeStroke(d));

  nodeUpdate.each(function (d) {
    const props = getStateItems(d.data);
    const n = props.length;
    const sel = d3.select(this);

    const boxH = NAME_H + n * PROP_H + BOX_PAD * 2;
    const nameTextY = n > 0 ? -boxH / 2 + BOX_PAD + 11 : 4;

    // Name
    const name = d.data.count > 1 ? `${d.data.count}× ${d.data.name}` : d.data.name;
    sel
      .select(".label-name")
      .attr("y", nameTextY)
      .text(name.length > 22 ? name.slice(0, 22) + "…" : name)
      .attr("fill", textFill(d));

    // Props lines
    const propsG = sel.select(".label-props");
    propsG.selectAll("*").remove();
    props.forEach((p, i) => {
      propsG
        .append("text")
        .attr("x", 0)
        .attr("y", nameTextY + 13 + i * PROP_H)
        .attr("font-size", "9px")
        .attr(
          "font-family",
          '"JetBrains Mono", "Fira Code", "Consolas", monospace',
        )
        .attr("fill", C.propText)
        .text(`~ ${p}`);
    });

    // Box outline — only shown when there are props
    const box = sel.select(".label-box");
    if (n > 0) {
      box
        .attr("x", -4)
        .attr("y", -boxH / 2)
        .attr("width", BOX_W)
        .attr("height", boxH)
        .attr("fill", "#0d1117")
        .attr("stroke", "#21262d");
    } else {
      box.attr("width", 0).attr("height", 0);
    }
  });

  node
    .exit()
    .transition()
    .duration(DUR)
    .attr("transform", () => `translate(${source.y},${source.x})`)
    .attr("opacity", 0)
    .remove();

  nodes.forEach((d) => {
    d.x0 = d.x;
    d.y0 = d.y;
  });
}

function fitToView() {
  setTimeout(() => {
    const bounds = g.node().getBBox();
    if (!bounds.width) return;
    const el = svg.node();
    const W = el.clientWidth || 800;
    const H = el.clientHeight || 600;
    const pad = 48;
    const scale = Math.min(
      (W - pad * 2) / bounds.width,
      (H - pad * 2) / bounds.height,
      1,
    );
    const tx = (W - scale * bounds.width) / 2 - scale * bounds.x;
    const ty = (H - scale * bounds.height) / 2 - scale * bounds.y;
    svg
      .transition()
      .duration(350)
      .call(
        zoomBehavior.transform,
        d3.zoomIdentity.translate(tx, ty).scale(scale),
      );
  }, 250);
}
