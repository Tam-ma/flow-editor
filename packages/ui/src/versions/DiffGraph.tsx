import { type ActionCatalog, type GraphDiff, liveEdges } from "@flow-editor/core";
import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useMemo, useRef, useState } from "react";
import { FlowCanvas, ZoomControls } from "../components/GraphView.tsx";
import { TipProvider } from "../components/Tip.tsx";
import { portsOf, type View } from "../geometry.ts";
import { RunMarksContext } from "../run/marks.tsx";
import { marksOf, ROUTE_KEY } from "./marks.ts";
import type { AnyAdapter } from "./read.ts";

/** Both versions in one graph: what came and went, moved and changed, each with a sign. */
export function DiffGraph(props: {
  diff: GraphDiff;
  adapter: AnyAdapter;
  catalog: ActionCatalog;
  before: unknown;
  after: unknown;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { diff, adapter, catalog, before, after } = props;
  const { graph } = diff;
  const held = useRef<View | null>(null);
  const [fit, setFit] = useState(0);
  const marks = useMemo(() => marksOf(diff), [diff]);
  const ports = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, portsOf(marks.slots(n.id))])),
    [graph, marks],
  );
  const live = useMemo(() => {
    // Only what is there now leads on: what went stands beside it.
    const now = diff.routes.filter((r) => r.state !== "was" && r.state !== "removed");
    return new Set(liveEdges({ ...graph, edges: now.map((r) => r.edge) }, catalog));
  }, [diff, graph, catalog]);
  const stepOf = useCallback(
    (id: string) => adapter.editor?.step(after, id) ?? adapter.editor?.step(before, id),
    [adapter, before, after],
  );
  return (
    <ReactFlowProvider>
      <div className="v-graph">
        <div className="v-key">
          <div className="v-key-items">
            {ROUTE_KEY.map((k) => (
              <span key={k.text} className="v-key-item">
                <svg width="26" height="8" aria-hidden="true">
                  <line
                    x1="0"
                    x2="26"
                    y1="4"
                    y2="4"
                    style={{ stroke: k.color }}
                    strokeWidth={k.width}
                    strokeDasharray={k.dash}
                  />
                </svg>
                <strong style={{ color: k.color }}>{k.sign.trim()}</strong> {k.text}
              </span>
            ))}
          </div>
          <ZoomControls held={held} onFit={() => setFit((n) => n + 1)} />
        </div>
        <div className="graph diff" data-testid="graph-diff">
          <TipProvider>
            {/* A run did nothing here: what it did is shown on the text that ran. */}
            <RunMarksContext value={null}>
              <FlowCanvas
                graph={graph}
                handles={marks.handles}
                ports={ports}
                live={live}
                stepOf={stepOf}
                marks={marks}
                selected={props.selected}
                onSelect={props.onSelect}
                held={held}
                fit={fit}
                // This view is of one pair: an edit of the open text does not move it.
                flow={held}
              />
            </RunMarksContext>
          </TipProvider>
        </div>
      </div>
    </ReactFlowProvider>
  );
}
