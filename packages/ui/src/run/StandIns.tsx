import {
  type ActionCatalog,
  type FlowGraph,
  type FlowNode,
  readValue,
  type SourceId,
} from "@flow-editor/core";
import {
  type Answer,
  clientOf,
  type PerVisit,
  type Result,
  type StandInSupport,
  type StepStandIns,
} from "@flow-editor/runner";
import { type ReactNode, useEffect, useState } from "react";
import type { RunSession } from "./session.ts";
import { useRunSession } from "./useRunSession.ts";

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Without the fields that say nothing. */
const tidy = <T extends object>(s: { [K in keyof T]: T[K] | undefined }): T =>
  Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== "")) as T;

/** What a person may answer a gate with; also its outcome, where an answer is a result. */
const CHOICES = ["approved", "rejected"];

/** The steps whose result can be stood in for: those that act, call, or ask a person. */
const canStandIn = (n: FlowNode) => n.kind === "action" || n.kind === "call" || n.kind === "gate";

/** What chosen steps report in the next run, in place of their normal made-up results. */
export function StandInsForm(props: {
  session: RunSession;
  source: SourceId;
  flowId: string;
  graph: FlowGraph;
  catalog: ActionCatalog;
  supports: StandInSupport;
}) {
  const { session, source, flowId, graph, catalog, supports } = props;
  const { choices, noResult } = clientOf(source);
  const s = useRunSession(session);
  const given = s.standIns.get(flowId);
  const steps = graph.nodes.filter((n) => canStandIn(n) && !noResult?.includes(n.action ?? ""));
  const left = steps.filter((n) => !given?.has(n.id));
  const unreadable = session.standInsProblem(flowId, null);
  const add = (n: FlowNode) => {
    const empty = supports.everyVisit ? { every: {} } : { visits: [{}] };
    const asks = n.kind === "gate" && supports.answers;
    session.setStandIn(flowId, n.id, asks ? { answers: empty } : { results: empty });
  };
  return (
    <fieldset className="stand-ins" data-testid="stand-ins">
      <legend>Stand-in results</legend>
      <p className="muted small">
        What a step reports instead of its usual made-up result: to try a failure, or a “no”.
        {supports.whole ? " It is the whole result: with no outputs given, there are none." : ""}
      </p>
      {[...(given ?? [])].map(([step, of]) => (
        <StepStandIn
          key={step}
          session={session}
          flowId={flowId}
          step={step}
          of={of}
          node={steps.find((n) => n.id === step || `${flowId}/${n.id}` === step)}
          catalog={catalog}
          supports={supports}
          choices={supports.answers ? choices : undefined}
          onChange={(v) => session.setStandIn(flowId, step, v)}
        />
      ))}
      <div className="stand-in-tools">
        <select
          aria-label="Add a stand-in result"
          value=""
          disabled={!left.length}
          onChange={(e) => {
            const n = left.find((x) => x.id === e.target.value);
            if (n) add(n);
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
          disabled={!given?.size || !!unreadable}
          title={unreadable ?? undefined}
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
  session: RunSession;
  flowId: string;
  step: string;
  of: StepStandIns;
  /** Undefined when the flow no longer has the step. */
  node: FlowNode | undefined;
  catalog: ActionCatalog;
  supports: StandInSupport;
  /** What the step may offer a person, where any step may ask. */
  choices: readonly string[] | undefined;
  onChange: (v: StepStandIns | null) => void;
}) {
  const { session, flowId, step, of, node, catalog, supports, choices, onChange } = props;
  /** Without one kind, when the other is there. */
  const without = (kind: keyof StepStandIns) => {
    const { [kind]: _, ...rest } = of;
    return Object.keys(rest).length ? () => onChange(rest) : undefined;
  };
  const outcomes =
    node?.kind === "gate" ? CHOICES : catalog.actions.find((a) => a.id === node?.action)?.outcomes;
  const usual = supports.whole ? "choose the outcome" : "the usual outcome";
  return (
    <div className="stand-in" data-testid={`stand-in-${step}`}>
      <div className="stand-in-head">
        <span className="mono">{step}</span>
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
      {of.results ? (
        <Visits<Result>
          name="result"
          step={step}
          of={of.results}
          supports={supports}
          onNone={without("results")}
          onChange={(results) => onChange({ ...of, results })}
        >
          {(v, i, about, change) => (
            <>
              {outcomes ? (
                <select
                  aria-label={`Outcome for ${about}`}
                  value={v.outcome ?? ""}
                  onChange={(e) => change(tidy<Result>({ ...v, outcome: e.target.value }))}
                >
                  <option value="">{usual}</option>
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
                  onChange={(e) => change(tidy<Result>({ ...v, outcome: e.target.value }))}
                />
              )}
              <OutputsInput
                label={`Outputs for ${about}`}
                value={v.outputs}
                draft={session.draftsOf(flowId).find((d) => d.step === step && d.visit === i)?.text}
                onDraft={(text) => session.setDraft(flowId, step, i, text)}
                onChange={(outputs) => change(tidy<Result>({ ...v, outputs }))}
              />
            </>
          )}
        </Visits>
      ) : null}
      {of.answers ? (
        <Visits<Answer>
          name="answer"
          step={step}
          of={of.answers}
          supports={supports}
          onNone={without("answers")}
          onChange={(answers) => onChange({ ...of, answers })}
        >
          {(v, _i, about, change) => (
            <>
              <select
                aria-label={`Answer for ${about}`}
                value={v.choice ?? ""}
                onChange={(e) => change(tidy<Answer>({ ...v, choice: e.target.value }))}
              >
                <option value="">the usual answer</option>
                {(choices ?? CHOICES).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label={`Words with the answer for ${about}`}
                placeholder="with the words…"
                value={v.answer ?? ""}
                onChange={(e) => change(tidy<Answer>({ ...v, answer: e.target.value }))}
              />
            </>
          )}
        </Visits>
      ) : choices ? (
        <div className="stand-in-more">
          <button
            type="button"
            className="link"
            onClick={() => onChange({ ...of, answers: { visits: [{}] } })}
            data-testid={`add-answer-${step}`}
          >
            + answer, for when it asks
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A step's results, or its answers: one for every visit or each visit's own. */
function Visits<T extends object>(props: {
  name: string;
  step: string;
  of: PerVisit<T>;
  supports: StandInSupport;
  /** Takes the last one away, where the step can do without. */
  onNone: (() => void) | undefined;
  onChange: (v: PerVisit<T>) => void;
  children: (v: T, i: number, about: string, change: (v: T) => void) => ReactNode;
}) {
  const { name, step, of, supports, onNone, onChange, children } = props;
  const every = "every" in of;
  const visits = every ? [of.every] : of.visits;
  const change = (i: number, to: T) =>
    onChange(every ? { every: to } : { visits: visits.map((v, at) => (at === i ? to : v)) });
  // A file may hold what this runner does not take: it is shown, to be put right here.
  const choose = (supports.everyVisit && supports.eachVisit) || every !== supports.everyVisit;
  return (
    <>
      {choose ? (
        <select
          aria-label={`When ${step} gets it`}
          value={every ? "every" : "visits"}
          onChange={(e) =>
            onChange(e.target.value === "every" ? { every: visits[0] ?? ({} as T) } : { visits })
          }
        >
          <option value="every">on every visit</option>
          <option value="visits">visit by visit</option>
        </select>
      ) : null}
      {visits.map((v, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a visit is its place in the list
        <div className="stand-in-visit" key={i}>
          {every ? null : <span className="muted small">Visit {i + 1}</span>}
          {children(v, i, every ? step : `${step}, visit ${i + 1}`, (to) => change(i, to))}
        </div>
      ))}
      {every ? null : (
        <div className="stand-in-more">
          <button
            type="button"
            className="link"
            onClick={() => onChange({ visits: [...visits, {} as T] })}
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
          ) : onNone ? (
            <button
              type="button"
              className="link"
              onClick={onNone}
              aria-label={`Remove the ${name} of ${step}, visit 1`}
            >
              − {name}
            </button>
          ) : null}
          {!supports.normalVisit && visits.some((v) => !Object.keys(v).length) ? (
            <span className="run-warn small">
              This runner needs {name === "answer" ? "an answer" : "a result"} for every visit
              listed.
            </span>
          ) : null}
        </div>
      )}
    </>
  );
}

/** The outputs, as a JSON object; empty for none. What cannot be read is kept as a draft. */
function OutputsInput(props: {
  label: string;
  value: Record<string, unknown> | undefined;
  /** What was written here that cannot be read. */
  draft: string | undefined;
  onDraft: (text: string | null) => void;
  onChange: (v: Record<string, unknown> | undefined) => void;
}) {
  const { label, value, draft, onDraft, onChange } = props;
  const read = (s: string): { value: Record<string, unknown> | undefined } | null => {
    if (!s.trim()) return { value: undefined };
    try {
      const v = readValue(s);
      return plain(v) ? { value: v } : null;
    } catch {
      return null;
    }
  };
  const show = (v: Record<string, unknown> | undefined) => (v ? JSON.stringify(v) : "");
  const now = show(value);
  /** As it is written here, with its own spaces. */
  const [written, setWritten] = useState(now);
  // Follows what was loaded from a file, not what is being typed here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the value changes elsewhere
  useEffect(() => {
    const r = read(written);
    if (draft === undefined && (!r || show(r.value) !== now)) setWritten(now);
  }, [now, draft]);
  const bad = draft !== undefined;
  return (
    <span className="stand-in-outputs">
      <input
        type="text"
        className={bad ? "mono bad" : "mono"}
        aria-label={label}
        aria-invalid={bad}
        placeholder='outputs, {"as": "JSON"}'
        spellCheck={false}
        value={draft ?? written}
        onChange={(e) => {
          const text = e.target.value;
          const r = read(text);
          setWritten(text);
          onDraft(r ? null : text);
          if (r) onChange(r.value);
        }}
      />
      {bad ? <span className="run-bad small">Not a JSON object</span> : null}
    </span>
  );
}
