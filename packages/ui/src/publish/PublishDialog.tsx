import { type ReactNode, useEffect, useRef, useState } from "react";
import { trapTab } from "../focus.ts";
import { failure, type Host } from "../host.ts";
import { type Choice, type PublishSource, useChoices } from "./candidates.ts";
import type { OtherPull, PublishFailure, PublishInfo, PublishPlan, PublishStep } from "./host.ts";
import { LeftBehind } from "./LeftBehind.tsx";
import { ProgressView } from "./ProgressView.tsx";
import type { PublishedVersion } from "./progress.ts";
import { summaryOf } from "./rules.ts";
import {
  type PublishJob,
  type PublishSession,
  useLeft,
  useProgress,
  usePublishJob,
} from "./session.ts";

const STEPS: [PublishStep, string][] = [
  ["tools", "Look for the programs"],
  ["sign-in", "Sign in to GitHub"],
  ["fetch", "Fetch main and look for the version there"],
  ["check", "Run the flows repository's checks"],
  ["push", "Push the branch"],
  ["open", "Open the pull request"],
];
const stepName = (step: PublishStep) => STEPS.find(([s]) => s === step)?.[1] ?? step;

/** The words on the button that opens the dialog. */
export function publishLabel(job: PublishJob | null, published: boolean, left: boolean): string {
  switch (job?.state.state) {
    case "working":
      return "Publishing…";
    case "confirm":
      return "Confirm publish…";
    case "failed":
      return "Not published…";
    case "opened":
      return "Pull request…";
    default:
      if (left) return "Unfinished publish…";
      return published ? "Deploys…" : "Publish…";
  }
}

/** The version that is open in the editor. */
export interface PublishTarget {
  from: PublishSource;
  open: PublishedVersion & { published: boolean };
}

/** Publishes the version that is open, and shows what became of it. */
export function PublishDialog(props: {
  host: Host;
  session: PublishSession;
  target: PublishTarget | null;
  onClose: () => void;
}) {
  const { session, target, onClose } = props;
  const job = usePublishJob(session);
  const left = useLeft(session);
  const ref = useRef<HTMLDivElement>(null);
  const state =
    job?.state.state ?? (!target ? "left" : target.open.published ? "published" : "draft");
  // Each part of it starts with the focus on the dialog, not on what is gone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another state is another part
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, [state]);
  // A publish of another flow, done with, leaves nothing to show.
  const nothing = !job && !target && !left.length;
  useEffect(() => {
    if (nothing) onClose();
  }, [nothing, onClose]);
  const named = job?.versions[0] ?? target?.open;
  const shown = named ? `${named.folder}/${named.id}@${named.version}` : left[0]?.branch;
  // A job that goes on is not left yet, and one that opens it says so itself.
  const over = !job || job.state.state === "failed" || job.state.state === "cancelled";
  /** What is over is done with; what is not goes on, and the button in the toolbar says so. */
  const close = () => {
    session.clear();
    onClose();
  };
  if (!shown) return null;
  return (
    <div className="dialog-backdrop">
      <div
        ref={ref}
        tabIndex={-1}
        className="dialog publish"
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        data-testid="publish"
        data-state={state}
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape") return;
          e.preventDefault();
          close();
        }}
      >
        <h2 id="publish-title">
          {state === "published" || state === "opened" ? "" : "Publish "}
          <span className="mono">{shown}</span>
        </h2>
        {job?.refused ? (
          <div className="error-note" role="alert">
            {job.refused}
          </div>
        ) : null}
        {over
          ? left.map((plan) => <Unfinished key={plan.commit} plan={plan} session={session} />)
          : null}
        <Part {...props} job={job} left={left.length > 0} onClose={close} />
      </div>
    </div>
  );
}

function Part(props: {
  host: Host;
  session: PublishSession;
  target: PublishTarget | null;
  job: PublishJob | null;
  left: boolean;
  onClose: () => void;
}) {
  const { host, session, target, job, left, onClose } = props;
  const state = job?.state;
  switch (state?.state) {
    case "working":
      return (
        <Working
          step={state.step}
          said={state.said}
          telling={job?.telling ?? false}
          onCancel={() => void session.cancel()}
          onClose={onClose}
        />
      );
    case "confirm":
      return (
        <Confirm
          plan={state.plan}
          telling={job?.telling ?? false}
          onYes={() => void session.confirm()}
          onCancel={() => void session.cancel()}
          onPull={(number) => void host.publisher.open("pull", number).catch(() => {})}
        />
      );
    case "opened":
      return (
        <>
          <p data-testid="opened">
            {state.already
              ? `It has a pull request already, #${state.pull.number}. Nothing was sent.`
              : `Pull request #${state.pull.number} was opened. After a review by someone else it can be merged, and is then deployed by itself.`}
          </p>
          <Published host={host} versions={job?.versions ?? []} onClose={onClose} />
        </>
      );
    case "failed":
      return <Failed failure={state} onBack={() => session.clear()} onClose={onClose} />;
    case "cancelled":
      return (
        <>
          <p data-testid="cancelled">
            {left
              ? "Cancelled. No pull request was opened."
              : "No pull request was opened, and nothing is left behind."}
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={() => session.clear()}>
              Back
            </button>
            <button type="button" className="primary" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      );
  }
  if (!target) {
    return (
      <div className="dialog-actions">
        <button type="button" className="primary" onClick={onClose}>
          Close
        </button>
      </div>
    );
  }
  return target.open.published ? (
    <Published host={host} versions={[target.open]} onClose={onClose} />
  ) : (
    <Draft host={host} session={session} {...target} onClose={onClose} />
  );
}

/** A branch that a publish left without a pull request, as far as is known here. */
function Unfinished(props: { plan: PublishPlan; session: PublishSession }) {
  const { plan, session } = props;
  return (
    <div className="banner-note warn" role="note" data-testid="unfinished">
      <strong>A publish was not finished.</strong> The branch <code>{plan.branch}</code> was sent to{" "}
      {plan.repository}, and no pull request is known here. It has {plan.files.join(", ")}.
      <div className="dialog-actions">
        <button type="button" onClick={() => void session.finish(plan, "remove")}>
          Remove the branch
        </button>
        <button type="button" onClick={() => void session.finish(plan, "open")}>
          Open its pull request
        </button>
      </div>
    </div>
  );
}

function Published(props: {
  host: Host;
  versions: readonly PublishedVersion[];
  onClose: () => void;
}) {
  const looked = useProgress(props.host.publisher, props.versions, true);
  return (
    <>
      <ProgressView looked={looked} host={props.host.publisher} />
      <div className="dialog-actions">
        <button type="button" onClick={looked.again} disabled={looked.looking}>
          {looked.looking ? "Looking…" : "Look again"}
        </button>
        <button type="button" className="primary" onClick={props.onClose}>
          Close
        </button>
      </div>
    </>
  );
}

const keyOf = (c: Choice) => c.file;

/** What to publish, and the words for it. */
function Draft(props: {
  host: Host;
  session: PublishSession;
  from: PublishSource;
  open: PublishedVersion;
  onClose: () => void;
}) {
  const { host, session, from, open } = props;
  const choices = useChoices(from, open.id, open.version);
  const there = useProgress(host.publisher, [open], false);
  const [info, setInfo] = useState<PublishInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [also, setAlso] = useState<ReadonlySet<string>>(new Set());
  /** The words as they were changed here. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    host.publisher.info().then(
      (i) => live && setInfo(i),
      (e) => live && setError(failure(e)),
    );
    return () => {
      live = false;
    };
  }, [host]);
  const [look, setLook] = useState(false);
  /** The pull request it has already. One that was closed may be followed by another. */
  const found = there.progress?.pull;
  const pull = found && found.state !== "closed" ? found : null;
  if (pull && look) return <Published host={host} versions={[open]} onClose={props.onClose} />;
  const [main, ...others] = choices ?? [];
  const holdOf = (folder: string) => info?.holds.find((h) => h.folder === folder)?.why;
  const held = holdOf(open.folder);
  const noteOf = (c: Choice) => notes[keyOf(c)] ?? c.note;
  const chosen = main ? [main, ...others.filter((c) => also.has(keyOf(c)))] : [];
  const summary = line ?? summaryOf(main ? noteOf(main) : "");
  const ready =
    !!info &&
    !held &&
    !pull &&
    chosen.length > 0 &&
    summary.trim() !== "" &&
    chosen.every((c) => c.problems.length === 0 && noteOf(c).trim() !== "");
  /** Pull requests with what goes along. One with the main flow keeps it from starting. */
  const same = (there.progress?.others ?? []).filter(
    (p) => p.number !== pull?.number && chosen.some((c) => p.files.includes(c.file)),
  );
  const start = () => {
    const request = {
      summary: summary.trim(),
      flows: chosen.map((c) => ({
        file: c.file,
        id: c.id,
        version: c.version,
        text: c.text,
        note: noteOf(c).trim(),
      })),
    };
    const versions = chosen.map(({ folder, id, version, file }) => ({
      folder,
      id,
      version,
      file,
    }));
    void session.start(from.listing.place.checkout, request, versions);
  };
  const noteField = (c: Choice, label: string) => (
    <label>
      {label}
      <textarea
        rows={3}
        value={noteOf(c)}
        onChange={(e) => setNotes({ ...notes, [keyOf(c)]: e.target.value })}
        data-testid={`publish-note-${c.id}`}
      />
    </label>
  );
  return (
    <form
      className="publish-part"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) start();
      }}
    >
      {held ? (
        <div className="banner-note warn" role="note" data-testid="held">
          <strong>On hold.</strong> {held}
        </div>
      ) : (
        <p className="muted">
          Opens a pull request in {info?.repository ?? "the flows repository"}. First its checks run
          here, which may take some minutes. Then you see all that is sent, and say yes or no.
        </p>
      )}
      {pull ? (
        <div className="banner-note" role="status" data-testid="has-pull">
          {pull.state === "merged"
            ? `It is published already, with pull request #${pull.number}. Your checkout does not know yet: fetch in it.`
            : `It has a pull request already, #${pull.number}.`}{" "}
          <button type="button" className="link" onClick={() => setLook(true)}>
            See where it is
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="error-note" role="alert">
          {error}
        </div>
      ) : null}
      {main ? (
        <>
          <Problems of={main} />
          {noteField(main, "Changelog note: the start of the pull request")}
          <label>
            What changes, in one line for the title
            <input
              value={summary}
              maxLength={200}
              onChange={(e) => setLine(e.target.value)}
              data-testid="publish-summary"
            />
          </label>
        </>
      ) : (
        <p className="muted">{choices ? "Its file is not there any more." : "Reading…"}</p>
      )}
      {others.length ? (
        <fieldset className="publish-others">
          <legend>Other drafts, for the same pull request</legend>
          {others.map((c) => {
            const why = holdOf(c.folder);
            const on = also.has(keyOf(c));
            return (
              <div key={keyOf(c)} className="publish-other">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!!why}
                    onChange={() => {
                      const next = new Set(also);
                      if (!next.delete(keyOf(c))) next.add(keyOf(c));
                      setAlso(next);
                    }}
                    data-testid={`publish-also-${c.id}`}
                  />
                  <span className="mono">
                    {c.folder}/{c.id}@{c.version}
                  </span>
                </label>
                {why ? <div className="muted small">On hold. {why}</div> : null}
                {on ? (
                  <>
                    <Problems of={c} />
                    {noteField(c, "Its changelog note")}
                  </>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ) : null}
      <LeftBehind
        host={host}
        from={from}
        chosen={chosen}
        onMade={(file) => setAlso((was) => new Set(was).add(file))}
      />
      <Others
        of={same.map(({ number, title }) => ({ number, title, sure: true }))}
        onPull={(number) => void host.publisher.open("pull", number).catch(() => {})}
      />
      <div className="dialog-actions">
        <button type="button" onClick={props.onClose}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!ready} data-testid="publish-check">
          Check it
        </button>
      </div>
    </form>
  );
}

/** The most problems of one version that are listed. */
const MOST = 6;

function Problems(props: { of: Choice }) {
  const { id, problems } = props.of;
  if (!problems.length) return null;
  return (
    <div className="error-note" role="alert" data-testid={`publish-problems-${id}`}>
      <strong>{id} cannot be published yet</strong>
      <ul>
        {problems.slice(0, MOST).map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      {problems.length > MOST ? `and ${problems.length - MOST} more` : null}
    </div>
  );
}

function Working(props: {
  step: PublishStep;
  said: string | null;
  telling: boolean;
  onCancel: () => void;
  onClose: () => void;
}) {
  const at = STEPS.findIndex(([s]) => s === props.step);
  const late = props.step === "push" || props.step === "open";
  return (
    <>
      <ol className="publish-steps" aria-label="Steps">
        {STEPS.map(([step, name], i) => {
          const is = i < at ? "done" : i === at ? "now" : "later";
          return (
            <li key={step} data-is={is} aria-current={is === "now" ? "step" : undefined}>
              {name}
            </li>
          );
        })}
      </ol>
      <p className="said mono small" data-testid="publish-said">
        {props.said ?? ""}
      </p>
      <div className="dialog-actions">
        <button type="button" onClick={props.onCancel} disabled={late || props.telling}>
          Cancel
        </button>
        <button type="button" onClick={props.onClose}>
          Go on in the background
        </button>
      </div>
    </>
  );
}

const Row = (props: { name: string; children: ReactNode }) => (
  <>
    <dt>{props.name}</dt>
    <dd>{props.children}</dd>
  </>
);

/** Other open pull requests with the same files. */
function Others(props: { of: OtherPull[]; onPull: (number: number) => void }) {
  if (!props.of.length) return null;
  return (
    <div className="banner-note warn" role="note" data-testid="others">
      <strong>Somebody may be publishing the same.</strong> Look at these open pull requests first:
      <ul>
        {props.of.map((o) => (
          <li key={o.number}>
            <button type="button" className="link" onClick={() => props.onPull(o.number)}>
              #{o.number}
            </button>{" "}
            {o.title}
            {o.sure ? null : " (it has too many files to tell)"}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** All that is about to be sent. */
function Confirm(props: {
  plan: PublishPlan;
  telling: boolean;
  onYes: () => void;
  onCancel: () => void;
  onPull: (number: number) => void;
}) {
  const { plan } = props;
  return (
    <>
      {plan.moved ? (
        <div className="banner-note warn" role="note" data-testid="moved">
          main has moved since you said yes, so everything was checked again. Please look once more.
        </div>
      ) : null}
      {plan.was ? (
        <div className="banner-note warn" role="note" data-testid="switched">
          You said yes as <strong>{plan.was}</strong>, and now <strong>{plan.account}</strong> is
          signed in to GitHub. Is that right?
        </div>
      ) : null}
      <Others of={plan.others} onPull={props.onPull} />
      <p>
        {plan.pushed
          ? "The branch is in the repository already. This opens its pull request:"
          : "The checks passed. Nothing has been sent yet. This is what goes to GitHub:"}
      </p>
      <dl className="publish-plan" data-testid="plan">
        <Row name="Repository">{plan.repository}</Row>
        <Row name="As">{plan.account}</Row>
        <Row name="Commit by">{plan.author}</Row>
        <Row name="Branch">
          <code>{plan.branch}</code>
        </Row>
        <Row name="Files">
          {plan.files.map((f) => (
            <code key={f}>{f}</code>
          ))}
        </Row>
        <Row name="Title">{plan.title}</Row>
        <Row name="Text">
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text is scrolled by keyboard */}
          <pre tabIndex={0}>{plan.body}</pre>
        </Row>
        <Row name="Checked with">
          {plan.checks
            .map((c) => `${c.repository} ${c.product} (${c.commit.slice(0, 10)})`)
            .join(", ") || "the flows repository's own rules"}
        </Row>
      </dl>
      <div className="dialog-actions">
        <button type="button" onClick={props.onCancel} disabled={props.telling}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          onClick={props.onYes}
          disabled={props.telling}
          data-testid="publish-yes"
        >
          Open the pull request
        </button>
      </div>
    </>
  );
}

function Failed(props: { failure: PublishFailure; onBack: () => void; onClose: () => void }) {
  const f = props.failure;
  /** The problems of each file, and those of none. */
  const byFile = new Map<string, string[]>();
  for (const p of f.report?.problems ?? []) {
    const m = /^(\S+\/\S+\.json): ([\s\S]*)$/.exec(p);
    const [file, text] = m ? [m[1] as string, m[2] as string] : ["", p];
    byFile.set(file, [...(byFile.get(file) ?? []), text]);
  }
  return (
    <>
      <div className="error-note" role="alert" data-testid="publish-failed">
        <strong>Not published.</strong> {stepName(f.step)}: {f.message}
      </div>
      {f.missing.length ? (
        <ul data-testid="publish-missing">
          {f.missing.map((m) => (
            <li key={m.name}>
              <strong>{m.name}</strong>: {m.why}
            </li>
          ))}
        </ul>
      ) : null}
      {[...byFile].map(([file, problems]) => (
        <div key={file} className="publish-file" data-testid="publish-file">
          {file ? <code>{file}</code> : null}
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ))}
      {f.report?.checks.length ? (
        <ul className="publish-checks">
          {f.report.checks.map((c) => (
            <li key={`${c.source} ${c.product}`} data-status={c.status}>
              {c.repository} ({c.product}): {c.status.replace("_", " ")}
            </li>
          ))}
        </ul>
      ) : null}
      {f.log.length ? (
        <details data-testid="publish-log">
          <summary>What the check wrote last</summary>
          <p className="muted small">
            This stays on this computer. It may contain text of your flows: look before you share
            it.
          </p>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text is scrolled by keyboard */}
          <pre tabIndex={0}>{f.log.join("\n")}</pre>
        </details>
      ) : null}
      <div className="dialog-actions">
        <button type="button" onClick={props.onBack}>
          Back
        </button>
        <button type="button" className="primary" onClick={props.onClose}>
          Close
        </button>
      </div>
    </>
  );
}
