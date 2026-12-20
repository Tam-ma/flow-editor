import type { ActionCatalog, FlowGraph, FlowNode } from "@flow-editor/core";
import {
  type StandIn,
  type StandInSupport,
  type StepStandIns,
  standInFor,
} from "@flow-editor/runner";
import { useEffect, useState } from "react";
import type { RunSession } from "./session.ts";
import { useRunSession } from "./useRunSession.ts";

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A stand-in without the fields that say nothing. */
const tidy = (s: { [K in keyof StandIn]: StandIn[K] | undefined }): StandIn =>
  Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== "")) as StandIn;

/** The steps whose result can be stood in for: those that act, call, or ask a person. */
const canStandIn = (n: FlowNode) => n.kind === "action" || n.kind === "call" || n.kind === "gate";

/** What chosen steps report in the next run, in place of their normal made-up results. */
export function StandInsForm(props: {
  session: RunSession;
  flowId: string;
  graph: FlowGraph;
  catalog: ActionCatalog;
  supports: StandInSupport;
}) {
  const { session, flowId, graph, catalog, supports } = props;
  const s = useRunSession(session);
  const given = s.standIns.get(flowId);
  const steps = graph.nodes.filter(canStandIn);
  const left = steps.filter((n) => !given?.has(n.id));
  return (
    <fieldset className="stand-ins" data-testid="stand-ins">
      <legend>Stand-in results</legend>
      <p className="muted small">
        What a step reports instead of its usual made-up result: to try a failure, or a “no”.
      </p>
      {[...(given ?? [])].map(([step, of]) => (
        <StepStandIn
          key={step}
          step={step}
          of={of}
          node={steps.find((n) => n.id === step || `${flowId}/${n.id}` === step)}
          catalog={catalog}
          supports={supports}
          onChange={(v) => session.setStandIn(flowId, step, v)}
        />
      ))}
      <div className="stand-in-tools">
        <select
          aria-label="Add a stand-in result"
          value=""
          disabled={!left.length}
          onChange={(e) => {
            if (!e.target.value) return;
            session.setStandIn(
              flowId,
              e.target.value,
              supports.everyVisit ? { every: {} } : { visits: [{}] },
            );
          }}
          data-testid="add-stand-in"
        >
          <option value="">Add a step…</option>
          {left.map((n) => (
            <option key={n.id} value={n.id}>
              {n.id}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button
          type="button"
          onClick={() => void session.loadStandIns(flowId)}
          data-testid="load-stand-ins"
        >
          Load…
        </button>
        <button
          type="button"
          disabled={!given?.size}
          onClick={() => void session.saveStandIns(flowId)}
          data-testid="save-stand-ins"
        >
          Save…
        </button>
      </div>
    </fieldset>
  );
}

function StepStandIn(props: {
  step: string;
  of: StepStandIns;
  /** Undefined when the flow no longer has the step. */
  node: FlowNode | undefined;
  catalog: ActionCatalog;
  supports: StandInSupport;
  onChange: (v: StepStandIns | null) => void;
}) {
  const { step, of, node, catalog, supports, onChange } = props;
  const every = "every" in of;
  const visits = every ? [of.every] : of.visits;
  const outcomes = catalog.actions.find((a) => a.id === node?.action)?.outcomes;
  const change = (i: number, to: StandIn) =>
    onChange(every ? { every: to } : { visits: visits.map((v, at) => (at === i ? to : v)) });
  return (
    <div className="stand-in" data-testid={`stand-in-${step}`}>
      <div className="stand-in-head">
        <span className="mono">{step}</span>
        {supports.everyVisit ? (
          <select
            aria-label={`When ${step} gets it`}
            value={every ? "every" : "visits"}
            onChange={(e) =>
              onChange(e.target.value === "every" ? { every: visits[0] ?? {} } : { visits })
            }
          >
            <option value="every">on every visit</option>
            <option value="visits">visit by visit</option>
          </select>
        ) : null}
        <button
          type="button"
          className="link"
          onClick={() => onChange(null)}
          aria-label={`Remove the stand-in for ${step}`}
        >
          ×
        </button>
      </div>
      {node ? null : <p className="run-warn small">This flow has no such step.</p>}
      {visits.map((v, i) => {
        const about = every ? step : `${step}, visit ${i + 1}`;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a visit is its place in the list
          <div className="stand-in-visit" key={i}>
            {every ? null : <span className="muted small">Visit {i + 1}</span>}
            {node?.kind === "gate" ? (
              <>
                <select
                  aria-label={`Answer for ${about}`}
                  value={v.choice ?? ""}
                  onChange={(e) => change(i, tidy({ ...v, choice: e.target.value }))}
                >
                  <option value="">the usual answer</option>
                  <option value="approved">approved</option>
                  <option value="rejected">rejected</option>
                </select>
                <input
                  type="text"
                  aria-label={`Words with the answer for ${about}`}
                  placeholder="with the words…"
                  value={v.answer ?? ""}
                  onChange={(e) => change(i, tidy({ ...v, answer: e.target.value }))}
                />
              </>
            ) : (
              <>
                {outcomes ? (
                  <select
                    aria-label={`Outcome for ${about}`}
                    value={v.outcome ?? ""}
                    onChange={(e) => change(i, tidy({ ...v, outcome: e.target.value }))}
                  >
                    <option value="">the usual outcome</option>
                    {outcomes.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    aria-label={`Outcome for ${about}`}
                    placeholder="outcome"
                    value={v.outcome ?? ""}
                    onChange={(e) => change(i, tidy({ ...v, outcome: e.target.value }))}
                  />
                )}
                <OutputsInput
                  label={`Outputs for ${about}`}
                  value={v.outputs}
                  onChange={(outputs) => change(i, tidy({ ...v, outputs }))}
                />
              </>
            )}
          </div>
        );
      })}
      {every ? null : (
        <div className="stand-in-more">
          <button
            type="button"
            className="link"
            onClick={() => onChange({ visits: [...visits, {}] })}
          >
            + visit {visits.length + 1}
          </button>
          {visits.length > 1 ? (
            <button
              type="button"
              className="link"
              onClick={() => onChange({ visits: visits.slice(0, -1) })}
            >
              − visit {visits.length}
            </button>
          ) : null}
          {!supports.normalVisit && visits.some((_, i) => !standInFor(of, i + 1)) ? (
            <span className="run-warn small">This runner needs one for every visit listed.</span>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The outputs to change, as a JSON object. Empty for none; kept only when it can be read. */
function OutputsInput(props: {
  label: string;
  value: Record<string, unknown> | undefined;
  onChange: (v: Record<string, unknown> | undefined) => void;
}) {
  const read = (s: string): { value: Record<string, unknown> | undefined } | null => {
    if (!s.trim()) return { value: undefined };
    try {
      const v: unknown = JSON.parse(s);
      return plain(v) ? { value: v } : null;
    } catch {
      return null;
    }
  };
  const show = (v: Record<string, unknown> | undefined) => (v ? JSON.stringify(v) : "");
  const [draft, setDraft] = useState(() => show(props.value));
  const now = show(props.value);
  // Follows what was loaded from a file, not what is being typed here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the value changes elsewhere
  useEffect(() => {
    const r = read(draft);
    if (!r || show(r.value) !== now) setDraft(now);
  }, [now]);
  const bad = !read(draft);
  return (
    <input
      type="text"
      className={bad ? "mono bad" : "mono"}
      aria-label={props.label}
      aria-invalid={bad}
      title={bad ? "Write the outputs as a JSON object" : undefined}
      placeholder='outputs, such as {"count": 0}'
      spellCheck={false}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const r = read(e.target.value);
        if (r) props.onChange(r.value);
      }}
    />
  );
}
