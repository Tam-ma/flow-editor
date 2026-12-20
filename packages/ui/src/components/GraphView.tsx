import {
  type ActionCatalog,
  END,
  edgeHandles,
  type FlowNode,
  issueNodeId,
  liveEdges,
  type RouteSlot,
} from "@flow-editor/core";
import {
  Background,
  type Connection,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
} from "@xyflow/react";
import { memo, useEffect, useMemo } from "react";
import { layoutGraph } from "../layout.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { EDGE_COLORS, KIND_INFO } from "./kinds.tsx";

interface StepData extends Record<string, unknown> {
  node: FlowNode;
  slots: RouteSlot[];
  errors: number;
  warnings: number;
  subtitle: string;
  selected: boolean;
}

type StepNodeType = Node<StepData, "step">;
type EndNodeType = Node<Record<string, never>, "end">;

/**
 * The smallest zoom a flow opens at: below it the step text is hard to read. A flow larger than
 * the view at this zoom pans instead (drag the background); Fit view in the controls shows it
 * whole.
 */
const OPEN_ZOOM = 0.85;

const short = (s: string, n = 14) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function subtitleOf(n: FlowNode, step: Record<string, unknown> | undefined): string {
  switch (n.kind) {
    case "action":
      return n.action ?? "(no action)";
    case "call":
      return `${n.callee ?? "?"} ${n.calleeRange ?? ""}`.trim();
    case "loop":
      return `up to ${n.maxIterations ?? "?"} times`;
    case "outcome":
      return `ends: ${n.outcome ?? "?"}`;
    case "gate":
      return typeof step?.question === "string" ? step.question : "asks a person";
    case "wait":
      return typeof step?.timeout_ms === "number"
        ? `times out after ${step.timeout_ms} ms`
        : "waits";
    case "branch":
      return "on a condition";
    case "join":
      return `waits for ${typeof step?.mode === "string" ? step.mode : "all"}`;
    case "parallel":
      return "runs branches at once";
    default:
      return "";
  }
}

const StepNode = memo(function StepNode({ data }: NodeProps<StepNodeType>) {
  const { node, slots, errors, warnings, subtitle, selected } = data;
  const status = errors ? "has-errors" : warnings ? "has-warnings" : "";
  return (
    <div
      className={`step k-${node.kind} ${status} ${selected ? "selected" : ""}`}
      data-testid={`node-${node.id}`}
      data-issues={errors + warnings}
      title={node.title ?? node.id}
    >
      <Handle type="target" position={Position.Top} id="in" className="in-handle" />
      <div className="step-top">
        <span className="step-kind">
          <span aria-hidden>{KIND_INFO[node.kind].glyph}</span> {node.kind}
        </span>
        {errors + warnings > 0 ? (
          <span
            className={errors ? "step-flag error" : "step-flag warning"}
            title={`${errors} errors, ${warnings} warnings`}
            data-testid={`flag-${node.id}`}
          >
            {errors ? "!" : "?"} {errors + warnings}
          </span>
        ) : null}
      </div>
      <div className="step-id mono">{node.title ? node.title : node.id}</div>
      <div className="step-sub">{node.title ? `${node.id} · ${subtitle}` : subtitle}</div>
      <div className="slots">
        {slots.map((s) => (
          <span key={s.handle} className={`slot e-${s.kind}`} title={`${s.label}: drag to a step`}>
            {short(s.label)}
            <Handle
              type="source"
              position={Position.Bottom}
              id={s.handle}
              className={`out-handle e-${s.kind}`}
              style={{ background: EDGE_COLORS[s.kind] }}
            />
          </span>
        ))}
      </div>
    </div>
  );
});

function EndNode() {
  return (
    <div className="end-node" data-testid="node-end">
      <Handle type="target" position={Position.Top} id="in" className="in-handle" />
      End
    </div>
  );
}

const nodeTypes = { step: StepNode, end: EndNode };

export interface GraphViewProps {
  // biome-ignore lint/suspicious/noExplicitAny: the graph works on any source's document
  store: EditorStore<any>;
  catalog: ActionCatalog;
}

function Graph(props: GraphViewProps) {
  const { store, catalog } = props;
  const state = useEditorState(store);
  const { graph, doc, selected, issues, path, stale } = state;
  const editor = store.editor;
  const rf = useReactFlow();

  const counts = useMemo(() => {
    const m = new Map<string, { errors: number; warnings: number }>();
    for (const i of issues) {
      const id = issueNodeId(i, graph);
      if (!id) continue;
      const c = m.get(id) ?? { errors: 0, warnings: 0 };
      if (i.severity === "error") c.errors++;
      else if (i.severity === "warning") c.warnings++;
      m.set(id, c);
    }
    return m;
  }, [issues, graph]);

  const positions = useMemo(() => (graph ? layoutGraph(graph) : new Map()), [graph]);

  const nodes = useMemo<(StepNodeType | EndNodeType)[]>(() => {
    if (!graph) return [];
    const out: (StepNodeType | EndNodeType)[] = graph.nodes.map((n) => {
      const box = positions.get(n.id) ?? { x: 0, y: 0 };
      const c = counts.get(n.id) ?? { errors: 0, warnings: 0 };
      const step = editor && doc !== null ? editor.step(doc, n.id) : undefined;
      return {
        id: n.id,
        type: "step",
        position: { x: box.x, y: box.y },
        selected: n.id === selected,
        data: {
          node: n,
          slots: editor && doc !== null ? editor.routeSlots(doc, n.id, catalog) : [],
          errors: c.errors,
          warnings: c.warnings,
          subtitle: subtitleOf(n, step),
          selected: n.id === selected,
        },
      };
    });
    const end = positions.get(END);
    if (end) out.push({ id: END, type: "end", position: { x: end.x, y: end.y }, data: {} });
    return out;
  }, [graph, positions, counts, selected, editor, doc, catalog]);

  const edges = useMemo<Edge[]>(() => {
    if (!graph) return [];
    const ids = new Set(graph.nodes.map((n) => n.id));
    const live = new Set(liveEdges(graph, catalog));
    const handles = edgeHandles(graph.edges);
    return graph.edges.flatMap((e, i) => {
      if (!ids.has(e.from) || !(ids.has(e.to) || e.to === END)) return [];
      const color = EDGE_COLORS[e.kind];
      const faded = !live.has(e);
      const label =
        e.kind === "next"
          ? undefined
          : e.kind === "case"
            ? short(e.label ?? "case", 22)
            : e.kind === "on"
              ? e.label
              : e.kind === "timeout"
                ? "on timeout"
                : e.kind;
      return [
        {
          id: `${e.from}->${e.to}#${i}`,
          source: e.from,
          target: e.to,
          sourceHandle: handles[i],
          targetHandle: "in",
          type: "smoothstep",
          label,
          className: faded ? "faded" : undefined,
          data: { kind: e.kind },
          style: {
            stroke: color,
            strokeWidth: 1.6,
            ...(faded ? { strokeDasharray: "4 4", opacity: 0.35 } : {}),
          },
          labelStyle: { fill: color, fontWeight: 600, fontSize: 11 },
          labelBgStyle: { fill: "#ffffff", fillOpacity: 0.92 },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
          ...(faded ? { ariaLabel: "impossible route: every outcome is routed" } : {}),
        },
      ];
    });
  }, [graph, catalog]);

  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);

  // Place the flow when another flow opens, the number of steps changes or the view is resized:
  // as large as fits, up to 1, but never below OPEN_ZOOM. What does not fit pans: centred on
  // the selected step (or the first) across, its top shown down.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit on these changes only
  useEffect(() => {
    if (!width || !height || positions.size === 0) return;
    const boxes = [...positions.values()];
    const left = Math.min(...boxes.map((b) => b.x));
    const top = Math.min(...boxes.map((b) => b.y));
    const right = Math.max(...boxes.map((b) => b.x + b.width));
    const bottom = Math.max(...boxes.map((b) => b.y + b.height));
    const pad = 28;
    const fit = Math.min((width - 2 * pad) / (right - left), (height - 2 * pad) / (bottom - top));
    const zoom = Math.min(1, Math.max(OPEN_ZOOM, fit));
    const first = graph?.nodes[0] ? positions.get(graph.nodes[0].id) : undefined;
    const focus = (selected ? positions.get(selected) : undefined) ?? first ?? boxes[0]!;
    let x: number;
    if ((right - left) * zoom + 2 * pad <= width) {
      x = (width - (right - left) * zoom) / 2 - left * zoom;
    } else {
      x = width / 2 - (focus.x + focus.width / 2) * zoom;
      // No empty space past either side of the flow.
      x = Math.min(pad - left * zoom, Math.max(width - pad - right * zoom, x));
    }
    const y =
      (bottom - top) * zoom + 2 * pad > height
        ? pad - top * zoom
        : (height - (bottom - top) * zoom) / 2 - top * zoom;
    rf.setViewport({ x, y, zoom });
  }, [path, graph?.nodes.length, width, height, rf]);

  // Bring the selected step into view (an issue picked below, a step picked in the list).
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the selection only
  useEffect(() => {
    if (!selected || !width || !height) return;
    const b = positions.get(selected);
    if (!b) return;
    const { x, y, zoom } = rf.getViewport();
    const sx = b.x * zoom + x;
    const sy = b.y * zoom + y;
    const inside =
      sx >= 0 && sy >= 0 && sx + b.width * zoom <= width && sy + b.height * zoom <= height;
    if (!inside) rf.setCenter(b.x + b.width / 2, b.y + b.height / 2, { zoom, duration: 200 });
  }, [selected]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      nodesDraggable={false}
      nodesConnectable={!!editor && !stale}
      elementsSelectable
      deleteKeyCode={null}
      minZoom={0.2}
      maxZoom={1.6}
      proOptions={{ hideAttribution: true }}
      onNodeClick={(_, n) => store.select(n.id === END ? null : n.id)}
      onPaneClick={() => store.select(null)}
      onConnect={(c: Connection) => {
        if (stale) return;
        if (c.source && c.target && c.sourceHandle)
          store.connect(c.source, c.sourceHandle, c.target);
      }}
      isValidConnection={(c) => c.source !== c.target || c.sourceHandle === "body"}
    >
      <Background gap={20} size={1} color="#d9dee7" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

/** The flow as a graph, laid out automatically; drag from a slot to a step to route it. */
export function GraphView(props: GraphViewProps) {
  const stale = useEditorState(props.store).stale;
  return (
    <div
      className={stale ? "graph stale" : "graph"}
      data-testid="graph"
      title={
        stale ? "The JSON does not parse: this is the last version that did, read-only" : undefined
      }
    >
      <ReactFlowProvider>
        <Graph {...props} />
      </ReactFlowProvider>
    </div>
  );
}
