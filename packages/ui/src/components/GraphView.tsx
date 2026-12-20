import {
  type ActionCatalog,
  END,
  edgeHandles,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  issueNodeId,
  liveEdges,
  timeText,
} from "@flow-editor/core";
import {
  Background,
  BaseEdge,
  type Connection,
  type Edge,
  type EdgeProps,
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
import {
  type CSSProperties,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import {
  fitReadable,
  isInside,
  keepInside,
  labelPlaces,
  loopRect,
  type PlacedLabel,
  PORT_FONT,
  type Port,
  placeLabels,
  placesAround,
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
import {
  type Box,
  type Layout,
  layoutFlow,
  NODE_HEIGHT,
  NODE_WIDTH,
  type Point,
} from "../layout.ts";
import { StepRunMarks, useStepMark } from "../run/marks.tsx";
import type { EditorStore } from "../store.ts";
import { LANE_COLOR, NEVER_COLOR, TONES, type Tone, toneOf, toneOfEdge } from "../tones.ts";
import { useEditorState } from "../useStore.ts";
import { KIND_INFO } from "./kinds.tsx";
import { type GraphMarks, type RouteMark, routeText, type StepMark } from "./marks.ts";
import { TipProvider, useTip, useTipProps } from "./Tip.tsx";

interface StepData extends Record<string, unknown> {
  node: FlowNode;
  ports: Port[];
  /** What each port's route means, by its handle. */
  tones: Map<string, Tone>;
  /** The outcomes after which the step runs again. */
  again: string[];
  errors: number;
  warnings: number;
  subtitle: string;
  mark: StepMark | undefined;
  /** Its routes can be drawn anew. */
  editable: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  /** The keyboard reached the step: it comes into view. */
  onReach: (id: string) => void;
}

type StepNodeType = Node<StepData, "step">;
/** `ways`: each outcome that leads to the end, with the steps it is of. */
type EndNodeType = Node<{ ways: string }, "end">;

/** Small enough for a very large flow to fit whole. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 1.6;

/** The room kept around a fitted flow, on screen. */
const PAD = 22;

/** The room that the ring around what has the focus takes. */
const RING = 5;

/** What a join waits for: Desktop's `mode` is of the step, and Brain's an input of it. */
function joins(step: Record<string, unknown> | undefined): string {
  const params = step?.params as { mode?: unknown } | null | undefined;
  const mode = step?.mode ?? params?.mode ?? "all";
  if (typeof mode !== "string") return "branches";
  return /^waitany$/i.test(mode) ? "any" : /^waitall/i.test(mode) ? "all" : mode;
}

/** The second line of a step: what it does, in short. */
export function subtitleOf(n: FlowNode, step: Record<string, unknown> | undefined): string {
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
        ? `times out after ${timeText(step.timeout_ms, "ms")}`
        : "waits";
    case "branch":
      return "on a condition";
    case "join":
      return `waits for ${joins(step)}`;
    case "parallel":
      return "runs branches at once";
    default:
      return "";
  }
}

/** The zoom, for what keeps its size on screen. */
const useZoom = () => useStore((s) => s.transform[2]);

const StepNode = memo(function StepNode({ data }: NodeProps<StepNodeType>) {
  const { node, ports, tones, again, errors, warnings, subtitle, selected, onSelect, onReach } =
    data;
  const { mark, editable } = data;
  const status = errors ? "has-errors" : warnings ? "has-warnings" : "";
  const zoom = useZoom();
  const view = stepView(ports, zoom);
  const { detail, labels } = view;
  const name = node.title ? node.title : node.id;
  const sub = node.title ? `${node.id} · ${subtitle}` : subtitle;
  const ran = useStepMark(node.id);
  const tip = useTipProps();
  const about = `${name} (${node.kind}${mark ? `, ${mark.word}` : ""})\n${sub}`;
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
      className={`step ${detail} k-${node.kind} ${status} ${selected ? "selected" : ""}${mark ? ` m-${mark.state}` : ""} ${ran.className}`}
      data-testid={`node-${node.id}`}
      data-issues={errors + warnings}
      data-mark={mark?.state}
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
      {mark ? (
        <span className="step-mark" style={{ fontSize: Math.max(11, 11 / zoom) }}>
          {mark.sign}
          {detail === "shape" ? <span className="sr-only"> {mark.word}</span> : ` ${mark.word}`}
        </span>
      ) : null}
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
      {again.length ? <LoopMark id={node.id} again={again} zoom={zoom} tip={tip} /> : null}
      {ports.map((p) => {
        const tone = tones.get(p.handle) ?? toneOf(p);
        const area = portArea(p, zoom);
        const whole = labels && p.text === p.label;
        const on = tip(
          !editable || (area.usable && !whole)
            ? p.label
            : area.usable
              ? `${p.label}: drag its dot to a step`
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
              className={`port-button t-${tone} ${labels ? "port-label" : "port-dot"}`}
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
              isConnectable={editable && area.usable && detail !== "shape"}
              className="out-handle"
              style={{ "--dot": TONES[tone] } as CSSProperties}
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

/** The mark of the routes a step takes back to itself: no line, as it would only go round. */
function LoopMark(props: {
  id: string;
  again: string[];
  zoom: number;
  tip: ReturnType<typeof useTipProps>;
}) {
  const { x, y, width } = loopRect(
    { x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEIGHT },
    props.zoom,
  );
  const outcomes = props.again.join(", ");
  return (
    <button
      type="button"
      className="loop-mark"
      data-testid={`loop-${props.id}`}
      aria-label={`${props.id} runs again on ${outcomes}`}
      style={{ left: x - 4, top: y - 1, width, height: width, fontSize: width * 0.72 }}
      {...props.tip(`${outcomes}: runs this step again`)}
    >
      <span aria-hidden>↻</span>
    </button>
  );
}

function EndNode({ data }: NodeProps<EndNodeType>) {
  const zoom = useZoom();
  const { detail } = stepView([], zoom);
  const font = Math.max(12, 11 / zoom);
  const tip = useTipProps()(`The end of the flow\n${data.ways}`);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only, the button has the focus
    <div
      className={detail === "shape" ? "end-node shape" : "end-node"}
      data-testid="node-end"
      style={{ fontSize: font, "--grow": Math.max(1, 1 / zoom) } as CSSProperties}
      onMouseEnter={tip.onMouseEnter}
      onMouseLeave={tip.onMouseLeave}
    >
      <Handle type="target" position={Position.Top} id="in" className="in-handle" />
      <button
        type="button"
        aria-label="The end of the flow"
        onFocus={tip.onFocus}
        onBlur={tip.onBlur}
      >
        {detail === "shape" ? null : "End"}
      </button>
    </div>
  );
}

const nodeTypes = { step: StepNode, end: EndNode };

/** A route along the corners the layout gave it. */
function RouteEdge(props: EdgeProps) {
  const { lines } = props.data as { lines: Point[][] };
  return lines.map((corners, i) => (
    <BaseEdge
      // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity
      key={i}
      path={roundedPath(corners)}
      {...(props.style ? { style: props.style } : {})}
      {...(props.markerEnd && i === lines.length - 1 ? { markerEnd: props.markerEnd } : {})}
    />
  ));
}

const edgeTypes = { route: RouteEdge };

const ARROW = 16;
/** Where the arrow into a step or the end is. */
const arrowInto = (b: Box) => ({
  x: b.x + (b.width - ARROW) / 2,
  y: b.y - ARROW,
  width: ARROW,
  height: ARROW,
});
/** The width of a route's line. */
const LINE = 1.6;
/** An arrow of one size, however wide its line is. */
const arrow = (color: string, line = LINE) => ({
  type: MarkerType.ArrowClosed,
  color,
  width: (ARROW * LINE) / line,
  height: (ARROW * LINE) / line,
});
/** The look of a line as its mark says. */
const lineOf = (color: string, mark: RouteMark | undefined) => ({
  stroke: mark?.color ?? color,
  strokeWidth: mark?.width ?? LINE,
  ...(mark?.dash ? { strokeDasharray: mark.dash } : {}),
});

const NOWHERE = new Map<string, Box>();

export interface GraphViewProps {
  // biome-ignore lint/suspicious/noExplicitAny: the graph works on any source's document
  store: EditorStore<any>;
  catalog: ActionCatalog;
  /** The view the person set by panning or zooming; null while the graph fits its pane. */
  held: RefObject<View | null>;
  /** Changes when the person asks for the whole flow again. */
  fit: number;
  /** Another one for each flow shown. */
  flow: object;
}

interface Route {
  id: string;
  edge: FlowEdge;
  handle: string;
  corners: Point[];
  /** It goes on in the lane to the end, with others. */
  merged: boolean;
}

const NO_COUNT = { errors: 0, warnings: 0 };

function Graph(props: GraphViewProps) {
  const { store, catalog, held, fit, flow } = props;
  const state = useEditorState(store);
  const { graph, doc, selected, issues, stale } = state;
  const editor = store.editor;
  const fixed = state.locked !== null;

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

  const ports = useMemo(
    () =>
      new Map(
        (graph?.nodes ?? []).map((n) => [
          n.id,
          portsOf(editor && doc !== null && !fixed ? editor.routeSlots(doc, n.id, catalog) : []),
        ]),
      ),
    [graph, editor, doc, catalog, fixed],
  );

  const live = useMemo(() => new Set(graph ? liveEdges(graph, catalog) : []), [graph, catalog]);
  const handles = useMemo(() => edgeHandles(graph?.edges ?? []), [graph]);
  const stepOf = useCallback(
    (id: string) => (editor && doc !== null ? editor.step(doc, id) : undefined),
    [editor, doc],
  );
  const onSelect = useCallback((id: string | null) => store.select(id), [store]);

  return (
    <FlowCanvas
      graph={graph}
      handles={handles}
      ports={ports}
      live={live}
      counts={counts}
      stepOf={stepOf}
      selected={selected}
      onSelect={onSelect}
      onConnect={
        editor && !stale && !fixed
          ? (from, handle, to) => store.connect(from, handle, to)
          : undefined
      }
      held={held}
      fit={fit}
      flow={flow}
    />
  );
}

export interface FlowCanvasProps extends Pick<GraphViewProps, "held" | "fit" | "flow"> {
  graph: FlowGraph | null;
  /** Where each route leaves its step, by its place in the graph's edges. */
  handles: readonly string[];
  ports: ReadonlyMap<string, Port[]>;
  /** The routes a run can take. */
  live: ReadonlySet<FlowEdge>;
  /** The issues of each step. */
  counts?: ReadonlyMap<string, { errors: number; warnings: number }>;
  /** A step as it is stored, for its second line. */
  stepOf: (id: string) => Record<string, unknown> | undefined;
  /** What is drawn over the flow. */
  marks?: GraphMarks;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Routes a step from a port to another step; left out for a graph to look at. */
  onConnect?: ((from: string, handle: string, to: string) => void) | undefined;
}

/** Draws a graph, laid out automatically. It must stand in a TipProvider and a ReactFlowProvider. */
export function FlowCanvas(props: FlowCanvasProps) {
  const { graph, handles, ports, live, counts, stepOf, marks, selected, onSelect, held, fit } =
    props;
  const { onConnect, flow } = props;
  const editable = onConnect !== undefined;
  const rf = useReactFlow();
  const tip = useTip();

  const layout = useMemo<Layout | null>(() => {
    if (!graph) return null;
    const portX = (i: number) =>
      ports.get(graph.edges[i]!.from)?.find((p) => p.handle === handles[i])?.x ?? NODE_WIDTH / 2;
    return layoutFlow(graph, { portX, live });
  }, [graph, handles, ports, live]);
  const positions = layout?.boxes ?? NOWHERE;

  // React Flow measures a port when its step changes size, which a new port does not do.
  const remeasure = useUpdateNodeInternals();
  const places = JSON.stringify([...ports].map(([id, p]) => [id, p.map((x) => [x.handle, x.x])]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when a port moves
  useEffect(() => remeasure([...ports.keys()]), [places, remeasure]);

  const reach = useRef((_id: string) => {});
  const nodes = useMemo<(StepNodeType | EndNodeType)[]>(() => {
    if (!graph) return [];
    const tones = new Map<string, Map<string, Tone>>(graph.nodes.map((n) => [n.id, new Map()]));
    graph.edges.forEach((e, i) => {
      tones.get(e.from)?.set(handles[i]!, toneOfEdge(e));
    });
    const out: (StepNodeType | EndNodeType)[] = graph.nodes.map((n) => {
      const box = positions.get(n.id) ?? { x: 0, y: 0 };
      const c = counts?.get(n.id) ?? NO_COUNT;
      return {
        id: n.id,
        type: "step",
        position: { x: box.x, y: box.y },
        selected: n.id === selected,
        data: {
          node: n,
          ports: ports.get(n.id) ?? [],
          tones: tones.get(n.id)!,
          again: (layout?.loops.get(n.id) ?? []).map((i) => {
            const e = graph.edges[i]!;
            return marks?.route(e)?.text || routeText(e) || e.kind;
          }),
          errors: c.errors,
          warnings: c.warnings,
          subtitle: subtitleOf(n, stepOf(n.id)),
          mark: marks?.step(n.id),
          editable,
          selected: n.id === selected,
          onSelect,
          onReach: (id: string) => reach.current(id),
        },
      };
    });
    const end = positions.get(END);
    if (end) {
      const from = new Map<string, string[]>();
      for (const e of graph.edges) {
        const outcome = marks?.route(e)?.text || routeText(e) || e.kind;
        if (e.to === END) from.set(outcome, [...(from.get(outcome) ?? []), e.from]);
      }
      const ways = [...from].map(([outcome, steps]) => `${outcome}: ${steps.join(", ")}`);
      const data = { ways: ways.join("\n") };
      out.push({ id: END, type: "end", position: { x: end.x, y: end.y }, data });
    }
    return out;
  }, [
    graph,
    handles,
    layout,
    positions,
    ports,
    counts,
    selected,
    stepOf,
    marks,
    editable,
    onSelect,
  ]);

  const routes = useMemo<Route[]>(() => {
    if (!graph || !layout) return [];
    return graph.edges.flatMap((edge, i) => {
      const corners = layout.routes.get(i);
      if (!corners) return [];
      const id = `${edge.from}->${edge.to}#${i}`;
      return [{ id, edge, handle: handles[i]!, corners, merged: layout.merged.has(i) }];
    });
  }, [graph, handles, layout]);

  const edges = useMemo<Edge[]>(() => {
    const drawn: Edge[] = routes.map(({ id, edge: e, handle, corners, merged }) => {
      const mark = marks?.route(e);
      const faded = !live.has(e) && (!mark || !!mark.quiet);
      const line = lineOf(faded ? NEVER_COLOR : TONES[toneOfEdge(e)], mark);
      return {
        id,
        source: e.from,
        target: e.to,
        sourceHandle: handle,
        targetHandle: "in",
        type: "route",
        className: faded ? "faded" : undefined,
        // What changed is never under what did not.
        ...(mark && !mark.quiet ? { zIndex: 1 } : {}),
        data: { text: mark?.text ?? routeText(e), lines: [corners] },
        style: {
          ...line,
          ...(faded ? { strokeDasharray: "4 4" } : {}),
        },
        ...(merged ? {} : { markerEnd: arrow(line.stroke, line.strokeWidth) }),
        ...(faded ? { ariaLabel: "impossible route: every outcome is routed" } : {}),
      };
    });
    // The lane that the routes to the end share, under them.
    const inLane = routes.filter((r) => r.merged);
    if (inLane[0] && layout) {
      const all = inLane.map(
        ({ edge: e }) => `${e.from}: ${marks?.route(e)?.text || routeText(e) || e.kind}`,
      );
      // It looks like the routes in it when they all look the same.
      const first = marks?.route(inLane[0].edge);
      const same = inLane.every(({ edge }) => {
        const m = marks?.route(edge);
        return m?.color === first?.color && m?.dash === first?.dash;
      });
      const line = lineOf(LANE_COLOR, same && !first?.quiet ? first : undefined);
      drawn.unshift({
        id: "end-lane",
        source: inLane[0].edge.from,
        target: END,
        sourceHandle: inLane[0].handle,
        targetHandle: "in",
        type: "route",
        selectable: false,
        data: { text: `To the end\n${all.join("\n")}`, lines: layout.endLane },
        style: line,
        markerEnd: arrow(line.stroke, line.strokeWidth),
      });
    }
    return drawn;
  }, [routes, live, layout, marks]);

  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);

  /** The view asked for last, which the graph may still be moving to. */
  const asked = useRef<View | null>(null);
  const go = (view: View, duration = 0) => {
    asked.current = view;
    // A view that is the person's stays theirs after the app moved it.
    if (held.current) held.current = view;
    void rf.setViewport(view, { duration });
  };
  const pane = useRef({ width: 0, height: 0 });

  /** The flow and the fit for which only a part was shown, as the whole could not be read. */
  const partly = useRef<{ flow: object; fit: number } | null>(null);

  // Fit the whole flow when it opens or changes and when the pane changes size, unless the
  // person panned or zoomed: then the view is theirs until they ask for the whole flow. Of
  // theirs, a selected step that was in sight stays in sight as the pane changes. So it is with a
  // flow too large to be read whole: it opens where it starts, and an edit does not move it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `fit` asks for it again
  useEffect(() => {
    if (!width || !height || positions.size === 0) return;
    const was = pane.current;
    pane.current = { width, height };
    const b = selected ? positions.get(selected) : undefined;
    const stay = (view: View) => {
      const seen = b && (!was.width || isInside(view, b, was.width, was.height));
      go(seen ? keepInside(view, b, width, height, PAD) : view);
    };
    if (held.current) {
      stay(held.current);
      return;
    }
    const around = [
      ...[...positions].flatMap(([id, b]) => [b, ...portRects(b, ports.get(id) ?? [], 1)]),
      ...[...(layout?.loops.keys() ?? [])].map((id) => loopRect(positions.get(id)!, 0.1)),
      ...[...(layout?.routes.values() ?? [])].flat().map((p) => ({ ...p, width: 0, height: 0 })),
    ];
    const first = [...positions.values()].reduce((a, b) => (b.y < a.y ? b : a));
    const { view, whole } = fitReadable(around, b ?? first, width, height, PAD);
    const shown = partly.current;
    partly.current = whole ? null : { flow, fit };
    if (!whole && shown?.flow === flow && shown.fit === fit) stay(asked.current ?? view);
    else go(view);
  }, [positions, ports, width, height, rf, held, fit, flow]);

  /** Brings a step that is not whole in the pane, with its ring, to the pane's middle. */
  const bring = (id: string) => {
    const b = positions.get(id);
    if (!b || !width || !height) return;
    const view = held.current ?? rf.getViewport();
    if (isInside(view, b, width, height, RING)) return;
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
      nodesConnectable={editable}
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
      onNodeClick={(_, n) => onSelect(n.id === END ? null : n.id)}
      onPaneClick={() => onSelect(null)}
      onConnect={(c: Connection) => {
        if (c.source && c.target && c.sourceHandle) onConnect?.(c.source, c.sourceHandle, c.target);
      }}
      isValidConnection={(c) => c.source !== c.target || c.sourceHandle === "body"}
    >
      <Background gap={20} size={1} color="var(--grid)" />
      <RouteLabels
        routes={routes}
        live={live}
        layout={layout}
        ports={ports}
        marks={marks}
        onSelect={onSelect}
      />
    </ReactFlow>
  );
}

/** One label: of one route, or of every route that goes to the end with the same outcome. */
interface Label {
  id: string;
  text: string;
  routes: Route[];
}

/** The words on the routes, kept readable at every zoom and clear of steps and each other. */
function RouteLabels(props: {
  routes: Route[];
  live: ReadonlySet<FlowEdge>;
  layout: Layout | null;
  ports: ReadonlyMap<string, Port[]>;
  marks: GraphMarks | undefined;
  onSelect: (id: string) => void;
}) {
  const { routes, live, layout, ports, marks, onSelect } = props;
  const zoom = useZoom();
  const tip = useTipProps();
  const labels = useMemo(() => {
    const all = new Map<string, Label>();
    for (const r of routes) {
      const text = marks?.route(r.edge)?.text ?? routeText(r.edge);
      if (!text) continue;
      const id = r.merged ? `end: ${text}` : r.id;
      const l = all.get(id);
      if (l) l.routes.push(r);
      else all.set(id, { id, text, routes: [r] });
    }
    return [...all.values()];
  }, [routes, marks]);
  const placed = useMemo(() => {
    if (!layout) return new Map<string, PlacedLabel>();
    const rows = [...layout.boxes.values()];
    const obstacles = [...layout.boxes].flatMap(([id, b]) => [
      b,
      ...portRects(b, ports.get(id) ?? [], zoom),
      ...(layout.loops.has(id) ? [loopRect(b, zoom)] : []),
    ]);
    // A port that shows the whole label says it already.
    const said = ({ edge, handle }: Route) => {
      const mark = marks?.route(edge);
      if (mark && !mark.quiet) return false;
      const own = ports.get(edge.from) ?? [];
      const port = own.find((p) => p.handle === handle);
      return !port || (port.text === port.label && stepView(own, zoom).labels);
    };
    // What several routes end with stands where they meet, or around the end; never further up
    // the lane, where it would read as the outcome of the step next to it.
    const end = layout.boxes.get(END);
    const right = Math.max(...rows.map((b) => b.x + b.width));
    const atEnd = [
      ...layout.endLane
        .filter(([a, b]) => a!.y === b!.y)
        .flatMap((l) => labelPlaces(l, rows, zoom)),
      ...(end ? placesAround(end, Math.min(...rows.map((b) => b.x)), right, zoom) : []),
    ];
    return placeLabels(
      labels
        .filter((l) => !l.routes.every(said))
        .map((l): RouteLabel => {
          const own = labelPlaces(l.routes[0]!.corners, rows, zoom);
          const at = l.routes.length > 1 ? atEnd : l.routes[0]!.merged ? [...own, ...atEnd] : own;
          return { id: l.id, text: l.text, at };
        }),
      [...obstacles, ...(end ? [arrowInto(end)] : [])],
      zoom,
    );
  }, [labels, layout, ports, marks, zoom]);
  return (
    <ViewportPortal>
      {labels.map(({ id, text, routes: of }) => {
        const l = placed.get(id);
        if (!l) return null;
        const { edge } = of[0]!;
        const from = of.map((r) => r.edge.from).join(", ");
        // Between two versions, what did not change says nothing by its colour.
        const told = of.find((r) => {
          if (!marks) return live.has(r.edge);
          const mark = marks.route(r.edge);
          return mark && !mark.quiet;
        });
        return (
          <button
            key={id}
            type="button"
            className={told ? "route-label nopan" : "route-label nopan faded"}
            aria-label={`${from} to ${edge.to === END ? "the end" : edge.to}: ${text}`}
            tabIndex={l.text === text ? -1 : 0}
            style={{
              left: l.x,
              top: l.y,
              width: l.width,
              height: l.height,
              fontSize: l.font,
              ...(told
                ? { color: marks?.route(told.edge)?.color ?? TONES[toneOfEdge(told.edge)] }
                : {}),
            }}
            onClick={() => onSelect(edge.from)}
            {...tip(of.length > 1 ? `${text}, from ${from}` : text)}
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
        title="Show the whole flow, or as much of it as can be read"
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
