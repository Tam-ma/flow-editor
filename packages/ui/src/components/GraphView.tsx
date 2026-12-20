import {
  type ActionCatalog,
  END,
  edgeHandles,
  type FlowEdge,
  type FlowNode,
  issueNodeId,
  liveEdges,
} from "@flow-editor/core";
import {
  Background,
  BaseEdge,
  type Connection,
  type Edge,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
  ViewportPortal,
} from "@xyflow/react";
import { type CSSProperties, memo, type RefObject, useEffect, useMemo, useRef } from "react";
import {
  fitWhole,
  isInside,
  keepInside,
  laneCorners,
  PORT_FONT,
  PORT_Y,
  type Port,
  placeLabels,
  portArea,
  portLabelScale,
  portLabelWidth,
  portRects,
  portsOf,
  type RouteLabel,
  roundedPath,
  stepView,
  type View,
} from "../geometry.ts";
import { type Box, layoutFlow, type Point } from "../layout.ts";
import { SimulatedBadge, StepRunMarks, useStepMark } from "../run/marks.tsx";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { EDGE_COLORS, KIND_INFO } from "./kinds.tsx";
import { TipProvider, useTip, useTipProps } from "./Tip.tsx";

interface StepData extends Record<string, unknown> {
  node: FlowNode;
  ports: Port[];
  errors: number;
  warnings: number;
  subtitle: string;
  selected: boolean;
  onSelect: (id: string) => void;
  /** The keyboard reached the step: it comes into view. */
  onReach: (id: string) => void;
}

type StepNodeType = Node<StepData, "step">;
type EndNodeType = Node<Record<string, never>, "end">;

/** Small enough for a very large flow to fit whole. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 1.6;

/** The room kept around a fitted flow, on screen. */
const PAD = 22;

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

/** The zoom, for what keeps its size on screen. */
const useZoom = () => useStore((s) => s.transform[2]);

const StepNode = memo(function StepNode({ data }: NodeProps<StepNodeType>) {
  const { node, ports, errors, warnings, subtitle, selected, onSelect, onReach } = data;
  const status = errors ? "has-errors" : warnings ? "has-warnings" : "";
  const zoom = useZoom();
  const view = stepView(ports, zoom);
  const { detail, labels } = view;
  const name = node.title ? node.title : node.id;
  const sub = node.title ? `${node.id} · ${subtitle}` : subtitle;
  const ran = useStepMark(node.id);
  const tip = useTipProps();
  const about = `${name} (${node.kind})\n${sub}`;
  const onName = tip(about);
  const kind = (
    <span className="step-kind" aria-hidden={detail !== "full"}>
      <span aria-hidden>{KIND_INFO[node.kind].glyph}</span>
      {detail === "full" ? ` ${node.kind}` : null}
    </span>
  );
  const flag =
    errors + warnings > 0 ? (
      <span
        className={errors ? "step-flag error" : "step-flag warning"}
        title={`${errors} errors, ${warnings} warnings`}
        data-testid={`flag-${node.id}`}
      >
        {errors ? "!" : "?"} {errors + warnings}
      </span>
    ) : null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only, the name has the focus
    <div
      className={`step ${detail} k-${node.kind} ${status} ${selected ? "selected" : ""} ${ran.className}`}
      data-testid={`node-${node.id}`}
      data-issues={errors + warnings}
      onMouseEnter={onName.onMouseEnter}
      onMouseLeave={onName.onMouseLeave}
      style={
        {
          "--title": `${view.title}px`,
          "--sub": `${view.sub}px`,
          "--port": `${PORT_FONT * portLabelScale(zoom)}px`,
          "--grow": Math.max(1, 1 / zoom),
        } as CSSProperties
      }
    >
      <Handle type="target" position={Position.Top} id="in" className="in-handle" />
      {detail === "full" ? (
        <div className="step-top">
          {kind}
          {flag}
        </div>
      ) : null}
      <div className="step-line">
        {view.mark ? kind : null}
        <button
          type="button"
          className="step-id mono"
          aria-label={`${name}, ${node.kind}`}
          onFocus={(e) => {
            if (e.currentTarget.matches(":focus-visible")) onReach(node.id);
            onName.onFocus(e);
          }}
          onBlur={onName.onBlur}
        >
          {detail === "shape" ? null : name}
        </button>
        {view.mark ? flag : null}
      </div>
      {view.subtitle ? <div className="step-sub">{sub}</div> : null}
      <StepRunMarks stage={node.id} />
      {ports.map((p) => {
        const area = portArea(p, zoom);
        const whole = labels && p.text === p.label;
        const on = tip(
          area.usable
            ? whole
              ? `${p.label}: drag its dot to a step`
              : p.label
            : `${p.label}\nZoom in to drag it to a step, or route it in the inspector.`,
        );
        return (
          <span
            key={p.handle}
            className="port"
            style={
              {
                left: p.x,
                "--dot-size": `${area.dot}px`,
                "--hit": `${area.hit}px`,
              } as CSSProperties
            }
          >
            <button
              type="button"
              className={`port-button e-${p.kind} ${labels ? "port-label" : "port-dot"}`}
              style={labels ? { width: portLabelWidth(p, zoom) } : undefined}
              aria-label={`${node.id}: ${p.label}`}
              // Only what is not shown whole is a stop for the keyboard.
              tabIndex={whole || detail === "shape" ? -1 : 0}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(node.id);
              }}
              {...on}
            >
              {labels ? p.text : null}
            </button>
            <Handle
              type="source"
              position={Position.Bottom}
              id={p.handle}
              isConnectable={area.usable && detail !== "shape"}
              className={`out-handle e-${p.kind}`}
              style={{ "--dot": EDGE_COLORS[p.kind] } as CSSProperties}
              onMouseEnter={on.onMouseEnter}
              onMouseLeave={on.onMouseLeave}
              onMouseDown={on.onMouseLeave}
            />
          </span>
        );
      })}
    </div>
  );
});

function EndNode() {
  const zoom = useZoom();
  const font = Math.max(12, 11 / zoom);
  const tip = useTipProps()("The end of the flow");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only, and it does nothing
    <div
      className="end-node"
      data-testid="node-end"
      style={{ fontSize: font }}
      onMouseEnter={tip.onMouseEnter}
      onMouseLeave={tip.onMouseLeave}
    >
      <Handle type="target" position={Position.Top} id="in" className="in-handle" />
      {font <= 28 ? "End" : null}
    </div>
  );
}

const nodeTypes = { step: StepNode, end: EndNode };

/** A route that passes other steps: down its lane beside them. */
function LaneEdge(props: EdgeProps) {
  const { lane, boxes } = props.data as { lane: Point[]; boxes: Box[] };
  const corners = laneCorners(
    { x: props.sourceX, y: props.sourceY },
    { x: props.targetX, y: props.targetY },
    lane,
    boxes,
  );
  return (
    <BaseEdge
      path={roundedPath(corners)}
      {...(props.style ? { style: props.style } : {})}
      {...(props.markerEnd ? { markerEnd: props.markerEnd } : {})}
    />
  );
}

const edgeTypes = { lane: LaneEdge };

export interface GraphViewProps {
  // biome-ignore lint/suspicious/noExplicitAny: the graph works on any source's document
  store: EditorStore<any>;
  catalog: ActionCatalog;
  /** The view the person set by panning or zooming; null while the graph fits its pane. */
  held: RefObject<View | null>;
  /** Changes when the person asks for the whole flow again. */
  fit: number;
}

/** The words on a route; none for a plain "next". */
const routeText = (e: FlowEdge) =>
  e.kind === "next"
    ? ""
    : e.kind === "case"
      ? (e.label ?? "case")
      : e.kind === "on"
        ? (e.label ?? "")
        : e.kind === "timeout"
          ? "on timeout"
          : e.kind;

interface Route {
  id: string;
  edge: FlowEdge;
  handle: string;
  /** The way beside the steps, when the route passes any. */
  lane?: Point[] | undefined;
}

function Graph(props: GraphViewProps) {
  const { store, catalog, held, fit } = props;
  const state = useEditorState(store);
  const { graph, doc, selected, issues, stale } = state;
  const editor = store.editor;
  const rf = useReactFlow();
  const tip = useTip();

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

  const layout = useMemo(
    () => (graph ? layoutFlow(graph) : { boxes: new Map<string, Box>(), lanes: new Map() }),
    [graph],
  );
  const positions = layout.boxes;

  const ports = useMemo(
    () =>
      new Map(
        (graph?.nodes ?? []).map((n) => [
          n.id,
          portsOf(editor && doc !== null ? editor.routeSlots(doc, n.id, catalog) : []),
        ]),
      ),
    [graph, editor, doc, catalog],
  );

  // React Flow measures a port when its step changes size, which a new port does not do.
  const remeasure = useUpdateNodeInternals();
  const places = JSON.stringify([...ports].map(([id, p]) => [id, p.map((x) => [x.handle, x.x])]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when a port moves
  useEffect(() => remeasure([...ports.keys()]), [places, remeasure]);

  const reach = useRef((_id: string) => {});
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
          ports: ports.get(n.id) ?? [],
          errors: c.errors,
          warnings: c.warnings,
          subtitle: subtitleOf(n, step),
          selected: n.id === selected,
          onSelect: store.select.bind(store),
          onReach: (id: string) => reach.current(id),
        },
      };
    });
    const end = positions.get(END);
    if (end) out.push({ id: END, type: "end", position: { x: end.x, y: end.y }, data: {} });
    return out;
  }, [graph, positions, ports, counts, selected, editor, doc, store]);

  const routes = useMemo<Route[]>(() => {
    if (!graph) return [];
    const handles = edgeHandles(graph.edges);
    return graph.edges.flatMap((edge, i) =>
      positions.has(edge.from) && positions.has(edge.to)
        ? [
            {
              id: `${edge.from}->${edge.to}#${i}`,
              edge,
              handle: handles[i]!,
              lane: layout.lanes.get(i),
            },
          ]
        : [],
    );
  }, [graph, positions, layout]);

  const live = useMemo(() => new Set(graph ? liveEdges(graph, catalog) : []), [graph, catalog]);

  const edges = useMemo<Edge[]>(
    () =>
      routes.map(({ id, edge: e, handle, lane }) => {
        const color = EDGE_COLORS[e.kind];
        const faded = !live.has(e);
        return {
          id,
          source: e.from,
          target: e.to,
          sourceHandle: handle,
          targetHandle: "in",
          type: lane ? "lane" : "smoothstep",
          className: faded ? "faded" : undefined,
          data: { text: routeText(e), ...(lane ? { lane, boxes: [...positions.values()] } : {}) },
          style: {
            stroke: color,
            strokeWidth: 1.6,
            ...(faded ? { strokeDasharray: "4 4", opacity: 0.35 } : {}),
          },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
          ...(faded ? { ariaLabel: "impossible route: every outcome is routed" } : {}),
        };
      }),
    [routes, live, positions],
  );

  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);

  const go = (view: View, duration = 0) => {
    // A view that is the person's stays theirs after the app moved it.
    if (held.current) held.current = view;
    void rf.setViewport(view, { duration });
  };
  const pane = useRef({ width: 0, height: 0 });

  // Fit the whole flow when it opens or changes and when the pane changes size, unless the
  // person panned or zoomed: then the view is theirs until they ask for the whole flow. Of
  // theirs, a selected step that was in sight stays in sight as the pane changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `fit` asks for it again
  useEffect(() => {
    if (!width || !height || positions.size === 0) return;
    const was = pane.current;
    pane.current = { width, height };
    const view = held.current;
    if (view) {
      const b = selected ? positions.get(selected) : undefined;
      const seen = b && (!was.width || isInside(view, b, was.width, was.height));
      go(seen ? keepInside(view, b, width, height, PAD) : view);
      return;
    }
    const around = [...positions].flatMap(([id, b]) => [
      b,
      ...portRects(b, ports.get(id) ?? [], 1),
    ]);
    for (const p of [...layout.lanes.values()].flat()) around.push({ ...p, width: 0, height: 0 });
    go(fitWhole(around, width, height, PAD));
  }, [positions, ports, width, height, rf, held, fit]);

  /** Brings a step that is not whole in the pane to its middle. */
  const bring = (id: string) => {
    const b = positions.get(id);
    if (!b || !width || !height) return;
    const view = held.current ?? rf.getViewport();
    if (isInside(view, b, width, height)) return;
    const { zoom } = view;
    const x = width / 2 - (b.x + b.width / 2) * zoom;
    const y = height / 2 - (b.y + b.height / 2) * zoom;
    go({ x, y, zoom }, 200);
  };
  reach.current = bring;

  // Bring the selected step into view (an issue picked below, a step picked in the list).
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the selection only
  useEffect(() => {
    if (selected) bring(selected);
  }, [selected]);

  // The tip follows what it is for, and goes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the graph is drawn again
  useEffect(() => tip.refresh(), [nodes, edges, tip]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      nodesDraggable={false}
      nodesConnectable={!!editor && !stale}
      elementsSelectable
      edgesFocusable={false}
      // The step's name has the focus, and says more than the box around it.
      nodesFocusable={false}
      deleteKeyCode={null}
      minZoom={MIN_ZOOM}
      maxZoom={MAX_ZOOM}
      proOptions={{ hideAttribution: true }}
      // Only the person's own moves come with an event.
      onMove={(event, view) => {
        if (event) held.current = view;
        tip.refresh();
      }}
      onMoveStart={(event) => {
        if (event) tip.hide("hover");
      }}
      onEdgeMouseEnter={(e, edge) => {
        const text = String(edge.data?.text ?? "");
        const line = e.currentTarget.querySelector(".react-flow__edge-path");
        if (text) tip.show("hover", line ?? e.currentTarget, text);
      }}
      onEdgeMouseLeave={() => tip.hide("hover")}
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
      <RouteLabels routes={routes} live={live} positions={positions} ports={ports} store={store} />
      <SimulatedBadge />
    </ReactFlow>
  );
}

/** The words on the routes, kept readable at every zoom and clear of steps and each other. */
function RouteLabels(props: {
  routes: Route[];
  live: Set<FlowEdge>;
  positions: Map<string, Box>;
  ports: Map<string, Port[]>;
  store: GraphViewProps["store"];
}) {
  const { routes, live, positions, ports, store } = props;
  const zoom = useZoom();
  const tip = useTipProps();
  const placed = useMemo(() => {
    const obstacles = [...positions].flatMap(([id, b]) => [
      b,
      ...portRects(b, ports.get(id) ?? [], zoom),
    ]);
    const labels = routes.flatMap(({ id, edge, handle, lane }): RouteLabel[] => {
      const text = routeText(edge);
      const from = positions.get(edge.from)!;
      const to = positions.get(edge.to)!;
      const own = ports.get(edge.from) ?? [];
      const port = own.find((p) => p.handle === handle);
      // A port that shows the whole label says it already.
      if (!text || !port || (port.text === port.label && stepView(own, zoom).labels)) return [];
      const [sx, sy] = [from.x + port.x, from.y + PORT_Y];
      const [tx, ty] = [to.x + to.width / 2, to.y];
      const [, x, y] = getSmoothStepPath({
        sourceX: sx,
        sourceY: sy,
        sourcePosition: Position.Bottom,
        targetX: tx,
        targetY: ty,
        targetPosition: Position.Top,
      });
      const clear = 16 / zoom;
      const down = ty > sy;
      if (lane) {
        // Near where it leaves: further down its lane, it would seem to be another step's.
        return [{ id, text, at: [{ x: sx, y: sy + clear }, ...lane.slice(0, 2)] }];
      }
      return [
        {
          id,
          text,
          at: [
            { x, y },
            ...(down
              ? [
                  { x: tx, y: (y + ty) / 2 },
                  { x: sx, y: (sy + y) / 2 },
                ]
              : []),
            { x: tx, y: ty - clear },
            { x: sx, y: sy + clear },
          ],
        },
      ];
    });
    return placeLabels(labels, obstacles, zoom);
  }, [routes, positions, ports, zoom]);
  return (
    <ViewportPortal>
      {routes.map(({ id, edge }) => {
        const l = placed.get(id);
        if (!l) return null;
        const text = routeText(edge);
        return (
          <button
            key={id}
            type="button"
            className={live.has(edge) ? "route-label nopan" : "route-label nopan faded"}
            aria-label={`${edge.from} to ${edge.to === END ? "the end" : edge.to}: ${text}`}
            tabIndex={l.text === text ? -1 : 0}
            style={{
              left: l.x,
              top: l.y,
              width: l.width,
              height: l.height,
              fontSize: l.font,
              color: EDGE_COLORS[edge.kind],
            }}
            onClick={() => store.select(edge.from)}
            {...tip(text)}
          >
            {l.text}
          </button>
        );
      })}
    </ViewportPortal>
  );
}

/** Zoom out, zoom in and fit, kept outside the canvas so that they never cover a step. */
export function ZoomControls(props: { held: RefObject<View | null>; onFit: () => void }) {
  const rf = useReactFlow();
  const zoom = useZoom();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const by = (factor: number) => {
    const { x, y, zoom: z } = rf.getViewport();
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor));
    const k = next / z;
    const view = {
      x: width / 2 - (width / 2 - x) * k,
      y: height / 2 - (height / 2 - y) * k,
      zoom: next,
    };
    props.held.current = view;
    rf.setViewport(view);
  };
  return (
    <fieldset className="zoom" aria-label="Zoom" data-testid="zoom-controls">
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => by(1 / 1.2)}>
        −
      </button>
      <span className="zoom-level" data-testid="zoom-level">
        {Math.round(zoom * 100)}%
      </span>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => by(1.2)}>
        +
      </button>
      <button
        type="button"
        aria-label="Fit view"
        title="Show the whole flow"
        onClick={() => {
          props.held.current = null;
          props.onFit();
        }}
      >
        Fit
      </button>
    </fieldset>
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
      <TipProvider>
        <Graph {...props} />
      </TipProvider>
    </div>
  );
}
