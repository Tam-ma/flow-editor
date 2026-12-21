import type { ReactNode } from "react";
import { nameWords, tipOf } from "../components/controls.tsx";
import { plural } from "../versions/words.ts";
import { type ActionEntry, missingWords, NO_STEP } from "./entries.ts";
import type { Usage, UsedIn } from "./usage.ts";

/** Whether an action can be added to the open flow, and after which step; or why not. */
export type Adding = { after: string | null; flow: string } | { why: string };

/** Everything the catalog says of one action, and the button that adds it. */
export function ActionPage(props: {
  entry: ActionEntry;
  source: string;
  flowWord: string;
  adding: Adding;
  onAdd: () => void;
  usage: Usage;
  onOpen: (use: UsedIn) => void;
}) {
  const { entry: e, adding, usage } = props;
  const used = usage.by?.get(e.key) ?? [];
  const unsaid = missingWords(e, props.source);
  return (
    <div className="ap-body" data-testid="action-page">
      <div className="ap-head">
        {e.group ? <span className="ap-group">{e.group.title || e.group.id}</span> : null}
        <h2>{e.title}</h2>
        {e.description ? <p>{e.description}</p> : null}
      </div>
      <div className="ap-add">
        {"why" in adding ? (
          <>
            {e.use === "step" ? (
              <button type="button" className="primary" disabled data-testid="add-action">
                Add to the {props.flowWord}
              </button>
            ) : null}
            <p className={e.use === "none" ? "ap-off" : "muted small"} data-testid="why-not">
              {e.use === "none" && adding.why !== NO_STEP ? <b>{NO_STEP}. </b> : null}
              {adding.why}.
            </p>
          </>
        ) : (
          <>
            <button
              type="button"
              className="primary"
              onClick={props.onAdd}
              data-testid="add-action"
            >
              Add to the {props.flowWord}
            </button>
            <p className="muted small">
              {adding.after === null ? (
                <>As the first step of {adding.flow}.</>
              ) : (
                <>
                  After the step <span className="mono">{adding.after}</span> of {adding.flow}.
                </>
              )}
            </p>
          </>
        )}
      </div>
      {e.level || e.unnamedLevel || e.effect || e.waits ? (
        <dl className="ap-facts">
          {e.level ? (
            <Fact name="Approval">
              {e.level.name}
              {e.level.about ? <span className="ap-about">{e.level.about}</span> : null}
            </Fact>
          ) : null}
          {e.unnamedLevel ? (
            <Fact name="Approval">
              It cannot be shown in words: {props.source}'s list has no name for its level. The
              number is under Details.
            </Fact>
          ) : null}
          {e.effect ? <Fact name="Effect">{e.effect}</Fact> : null}
          {e.waits ? <Fact name="Waiting">The run waits at this step</Fact> : null}
        </dl>
      ) : null}
      {e.inputs ? (
        <Section title="Inputs">
          {e.inputs.length ? (
            <ul className="ap-list">
              {e.inputs.map((i) => (
                <li key={i.name}>
                  <div className="ap-line">
                    <Name name={i.name} label={i.label} />
                    <span className="ap-takes">
                      {i.required === undefined ? "" : i.required ? "needed, " : "optional, "}
                      {i.takes}
                    </span>
                  </div>
                  {i.description ? <div className="ap-about">{i.description}</div> : null}
                  {i.limit ? (
                    <div className="ap-limit">
                      <b>Limit:</b> {i.limit}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">It takes none.</p>
          )}
        </Section>
      ) : null}
      {e.limits.length ? (
        <Section title={e.inputs ? "Other limits" : "Limits"}>
          <ul className="ap-list">
            {e.limits.map((l) => (
              <li key={l.name}>
                <div className="ap-line">
                  <Name name={l.name} />
                  <span className="ap-takes">{l.text}</span>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {e.outputs?.length ? (
        <Section title="Gives back">
          <Named list={e.outputs.map((o) => ({ ...o, beside: o.takes, meaning: o.description }))} />
        </Section>
      ) : null}
      {e.outcomes?.length ? (
        <Section title="Can end with">
          <Named list={e.outcomes} />
        </Section>
      ) : null}
      {e.roles?.length ? (
        <Section title="Roles that may run it">
          <p>{e.roles.join(", ")}</p>
        </Section>
      ) : null}
      {e.use === "none" ? null : (
        <Section title="Used by">
          {usage.by === null ? (
            <p className="muted" role="status">
              Reading the {props.flowWord}s…
            </p>
          ) : used.length ? (
            <ul className="ap-uses">
              {used.map((u) => (
                <li key={`${u.path}:${u.part?.at ?? ""}`}>
                  <button
                    type="button"
                    onClick={() => props.onOpen(u)}
                    data-testid={`used-by-${u.part?.id ?? u.flowId}`}
                  >
                    <span className="ap-use-title">{u.title}</span>
                    <span className="muted small">
                      {u.version}, {u.note ? `${u.note}, ` : ""}
                      {plural(u.steps, "step")}
                      {u.byKind ? `, by ${u.steps === 1 ? "its" : "their"} kind` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted" data-testid="unused">
              No {props.flowWord} here uses it.
            </p>
          )}
          {usage.unread.length ? (
            <p className="warn-text small">Could not be read: {usage.unread.join(", ")}.</p>
          ) : null}
        </Section>
      )}
      {unsaid ? <p className="ap-unsaid">{unsaid}</p> : null}
      <details className="ap-details">
        <summary>Details</summary>
        <dl>
          {e.details.map(([name, value]) => (
            <Fact key={name} name={name}>
              <span className="mono">{value}</span>
            </Fact>
          ))}
        </dl>
        <h4>As the list of actions has it</h4>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: so that the keys can scroll it */}
        <pre tabIndex={0}>{JSON.stringify(e.raw, null, 2)}</pre>
      </details>
    </div>
  );
}

/** A name in words, with the one a flow uses in a tooltip on it. */
function Name(props: { name: string; label?: string | undefined }) {
  const words = props.label ?? nameWords(props.name);
  return (
    <span className="ap-named">
      <span className="ap-name" title={tipOf(props.name, words)}>
        {words}
      </span>
    </span>
  );
}

function Fact(props: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{props.name}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="ap-section">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function Named(props: { list: { name: string; beside?: string; meaning?: string | undefined }[] }) {
  return (
    <ul className="ap-list">
      {props.list.map((x) => (
        <li key={x.name}>
          <div className="ap-line">
            <Name name={x.name} />
            {x.beside ? <span className="ap-takes">{x.beside}</span> : null}
          </div>
          {x.meaning ? <div className="ap-about">{x.meaning}</div> : null}
        </li>
      ))}
    </ul>
  );
}
