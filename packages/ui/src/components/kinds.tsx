import type { EdgeKind, NodeKind } from "@flow-editor/core";

/** How each kind of step looks: a short glyph and a description for the palette. */
export const KIND_INFO: Record<NodeKind, { glyph: string; blurb: string }> = {
  action: { glyph: "▶", blurb: "Run one catalog action" },
  branch: { glyph: "◇", blurb: "Go one way or another on a condition" },
  parallel: { glyph: "⫴", blurb: "Run branches at once" },
  join: { glyph: "⋈", blurb: "Wait for parallel branches" },
  call: { glyph: "↪", blurb: "Run another flow" },
  loop: { glyph: "↻", blurb: "Repeat a body a bounded number of times" },
  wait: { glyph: "◷", blurb: "Wait for time or an event" },
  gate: { glyph: "✋", blurb: "Ask a person to approve" },
  outcome: { glyph: "◉", blurb: "End the flow with an outcome" },
};

/** The colour of each kind of route. */
export const EDGE_COLORS: Record<EdgeKind, string> = {
  next: "#64748b",
  on: "#7c3aed",
  case: "#2563eb",
  else: "#0891b2",
  fork: "#0d9488",
  body: "#c2410c",
  approved: "#15803d",
  rejected: "#b91c1c",
  timeout: "#b45309",
};

export function KindBadge(props: { kind: NodeKind }) {
  return (
    <span className={`kind-badge k-${props.kind}`}>
      <span aria-hidden>{KIND_INFO[props.kind].glyph}</span> {props.kind}
    </span>
  );
}
