import { useEffect, useRef, useState } from "react";
import { trapTab } from "../focus.ts";
import type { Host } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import { sameText } from "../store.ts";
import { Confirm, nameOf } from "./Confirm.tsx";
import { type Changelog, Draft, type OpenFlow } from "./Draft.tsx";
import type {
  PublishFailure,
  PublishMerge,
  PublishPlan,
  PublishStep,
  ReviewAgent,
  ReviewFinding,
} from "./host.ts";
import type { WithCallers } from "./LeftBehind.tsx";
import { Merging, Published } from "./Merging.tsx";
import { Details, Stages, sentence, stageOf } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { placeIn } from "./review.ts";
import {
  type PublishJob,
  type PublishSession,
  useLeft,
  usePublishJob,
  versionOf,
} from "./session.ts";

/** What went wrong at each step, in plain words: the host's own words are under Details. */
const FAILED: Record<PublishStep, string> = {
  tools: "The programs it needs are not ready on this computer.",
  "sign-in": "It could not sign in to GitHub.",
  fetch: "It could not get the newest flows from GitHub.",
  check: "The checks could not be run.",
  review: "The review could not be done.",
  push: "It could not be sent to GitHub.",
  open: "It could not be sent to GitHub.",
};

/** What is done at each step of the host: in short, and what exactly. */
const STEPS: Record<PublishStep, [says: string, exactly: string]> = {
  tools: ["Getting ready.", "Look for the programs"],
  "sign-in": ["Getting ready.", "Sign in to GitHub"],
  fetch: ["Getting the newest flows.", "Fetch main and look for the version there"],
  check: ["Running the checks. This may take some minutes.", "Run the flows repository's checks"],
  review: ["A coding agent reads what you changed. This may take some minutes.", "Review it"],
  push: ["Sending it to GitHub.", "Push the branch"],
  open: ["Sending it to GitHub.", "Open the pull request"],
};

const goes = (m: PublishMerge) => m.stage === "merging" || (m.stage === "waiting" && !m.blocked);
const held = (m: PublishMerge) => m.stage === "stopped" || (m.stage === "waiting" && m.blocked);

/** The words on the button that opens the dialog. */
export function publishLabel(
  job: PublishJob | null,
  published: boolean,
  left: boolean,
  merges: readonly PublishMerge[],
): string {
  switch (job?.state.state) {
    case "working":
      return "Publishing…";
    case "confirm":
      return "Confirm…";
    case "failed":
      return left ? "Finish publishing…" : "Not published…";
  }
  if (merges.some(held)) return "Not live yet…";
  if (left) return "Finish publishing…";
  if (merges.some(goes)) return "Publishing…";
  return published || job?.state.state === "opened" ? "Deploys…" : "Publish…";
}

/** The version that is open in the editor. */
export interface PublishTarget {
  from: WithCallers;
  open: PublishedVersion & { published: boolean; title?: string };
  /** The open flow's own changelog field, where it has one: edited here as in the flow. */
  changelog?: Changelog;
  /** The flow that is open, saved before it is checked. */
  own?: OpenFlow;
}

interface Props {
  host: Host;
  session: PublishSession;
  target: PublishTarget | null;
  merges: readonly PublishMerge[];
  /** The text of a file that is open, by its path in the flows repository. */
  textOf: (file: string) => string | undefined;
  /** Shows what a finding is about, in the flow. */
  onShow: (finding: ReviewFinding) => void;
  onClose: () => void;
}

/** Publishes the version that is open, and shows what became of it. */
export function PublishDialog(props: Props) {
  const { host, session, merges, onClose } = props;
  /**
   * The check that is being started. Its save may give the flow another id, and then nothing is
   * open to publish until the list has it: the check goes on with what it was started on.
   */
  const [busy, setBusy] = useState(false);
  const last = useRef(props.target);
  if (props.target) last.current = props.target;
  const target = props.target ?? (busy ? last.current : null);
  const job = usePublishJob(session);
  const left = useLeft(session);
  /** Another flow's pull request, when the person looks at that. */
  const [other, setOther] = useState<number | null>(null);
  const [agents, setAgents] = useState<readonly ReviewAgent[] | null>(null);
  useEffect(() => {
    let live = true;
    host.publisher.agents().then(
      (all) => live && setAgents(all),
      () => live && setAgents([]),
    );
    return () => {
      live = false;
    };
  }, [host]);
  // Another editor may have opened one, or stopped one, since they were read.
  useEffect(() => void session.lookAtMerges(), [session]);
  const ref = useRef<HTMLDivElement>(null);
  const opened = job?.state.state === "opened" ? job.state.pull.number : null;
  const mine = (m: PublishMerge) => m.files.some((f) => f.path === target?.open.file);
  const merge =
    merges.find((m) => m.pull === (other ?? opened)) ??
    (job ? undefined : merges.find((m) => mine(m) && m.stage !== "merged"));
  // A job that goes on is not left yet, and one that opens it says so itself.
  const over = !job || job.state.state === "failed" || job.state.state === "cancelled";
  const others = over && !merge ? merges.filter((m) => m !== merge) : [];
  const state = merge
    ? "opened"
    : (job?.state.state ?? (!target ? "left" : target.open.published ? "published" : "draft"));
  // Each part of it starts with the focus on the dialog, not on what is gone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another state is another part
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, [state, merge?.stage]);
  // A publish of another flow, done with, leaves nothing to show.
  const nothing = !job && !target && !left.length && !merges.length;
  useEffect(() => {
    if (nothing) onClose();
  }, [nothing, onClose]);
  const versions =
    merge && merge.pull !== opened ? merge.files.map((f) => versionOf(f.path)) : null;
  const named = versions
    ? target && versions[0]?.file === target.open.file
      ? target.open
      : versions[0]
    : (job?.versions[0] ?? target?.open);
  const shown = named ? nameOf(named) : "Publish";
  /** What is over is done with; what is not goes on, and the button in the toolbar says so. */
  const close = () => {
    if (merge?.stage === "merged") void session.tellMerge(merge.pull, "forget");
    session.clear();
    onClose();
  };
  if (nothing) return null;
  const damaged = left.filter((p) => p.broken !== null);
  const unfinished = over ? left.filter((p) => p.broken === null) : [];
  const done = state === "published" || state === "opened" || !named;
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
        <h2 id="publish-title">{done ? shown : `Publish ${shown}`}</h2>
        {job?.refused ? (
          <div className="error-note" role="alert">
            That was not done.
            <Details>{sentence(job.refused)}</Details>
          </div>
        ) : null}
        {over && !merge
          ? damaged.map((plan) => <Damaged key={plan.commit} plan={plan} session={session} />)
          : null}
        {others.map((m) => (
          <OnItsWay key={m.pull} merge={m} onSee={() => setOther(m.pull)} />
        ))}
        {merge ? (
          <Merging
            key={merge.pull}
            host={host}
            session={session}
            merge={merge}
            versions={versions ?? job?.versions ?? []}
            onAgain={() => {
              setOther(null);
              session.clear();
              void session.tellMerge(merge.pull, "forget");
            }}
            onClose={close}
          />
        ) : unfinished.length ? (
          // What was left is the whole story: what the failure that left it said is under Details.
          unfinished.map((plan, i) => (
            <Unfinished
              key={plan.commit}
              plan={plan}
              session={session}
              failure={job?.state.state === "failed" ? job.state : null}
              onClose={i === unfinished.length - 1 ? close : undefined}
            />
          ))
        ) : (
          <Part
            {...props}
            target={target}
            job={job}
            left={left.length > 0}
            agents={agents}
            onBusy={setBusy}
            onClose={close}
          />
        )}
      </div>
    </div>
  );
}

const way = (m: PublishMerge): string =>
  m.stage === "merged"
    ? "was published"
    : m.stage === "stopped"
      ? m.again
        ? "is not watched any more"
        : "is not live"
      : m.stage === "merging" || m.unknown
        ? "was sent to GitHub, and how it stands is not known now"
        : "is open on GitHub";

/** Another publish, from before. */
function OnItsWay(props: { merge: PublishMerge; onSee: () => void }) {
  const { merge } = props;
  const [first, ...more] = merge.files.map((f) => versionOf(f.path));
  return (
    <div
      className={held(merge) ? "banner-note warn" : "banner-note"}
      role="note"
      data-testid="on-its-way"
    >
      {first ? nameOf(first) : `#${merge.pull}`}
      {more.length ? ` and ${more.length} more` : ""} {way(merge)}.{" "}
      <button type="button" className="link" onClick={props.onSee}>
        See where it is
      </button>
    </div>
  );
}

function Part(
  props: Props & {
    job: PublishJob | null;
    left: boolean;
    agents: readonly ReviewAgent[] | null;
    onBusy: (busy: boolean) => void;
  },
) {
  const { host, session, target, job, left, agents, onClose } = props;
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
    case "confirm": {
      const versions = job?.versions ?? [];
      const changed = versions.some((v) => {
        const now = props.textOf(v.file);
        return v.text !== undefined && now !== undefined && !sameText(v.text, now);
      });
      return (
        <Confirm
          key={state.plan.ask}
          plan={state.plan}
          versions={versions}
          agents={agents}
          telling={job?.telling ?? false}
          changed={changed}
          whereIs={(f) => whereIs(target?.from, versions, f)}
          onYes={(answers) => void session.confirm(answers)}
          onReview={(agent) => void session.review(agent)}
          onFix={async (f) => {
            await session.giveUp();
            onClose();
            props.onShow(f);
          }}
          onCancel={() => void session.cancel()}
          onAgain={() => void session.giveUp()}
          onPull={(number) => void host.publisher.open("pull", number).catch(() => {})}
        />
      );
    }
    case "opened":
      return <Published host={host} versions={job?.versions ?? []} onClose={onClose} />;
    case "failed":
      return <Failed failure={state} onBack={() => session.clear()} onClose={onClose} />;
    case "cancelled":
      return (
        <>
          <p data-testid="cancelled">
            {left
              ? "Cancelled. It is not live."
              : "Nothing was published, and nothing is left behind."}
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
    <Draft
      host={host}
      session={session}
      {...target}
      agents={agents}
      onBusy={props.onBusy}
      onClose={onClose}
    />
  );
}

/** The step a finding is about, by its name in the flow. */
function whereIs(
  from: { source: SourceDef; contract: SourceContract } | undefined,
  versions: PublishJob["versions"],
  f: ReviewFinding,
): string | null {
  const v = versions.find((x) => x.file === f.file);
  if (!from || v?.text === undefined) return null;
  const { step } = placeIn(from.source, from.contract, v.text, f.pointer);
  const of = versions.length > 1 ? (v.title ?? v.id) : null;
  return [of, step ? `Step ${step}` : null].filter(Boolean).join(", ") || null;
}

/** A record of a publish that cannot be read. */
function Damaged(props: { plan: PublishPlan; session: PublishSession }) {
  const { plan, session } = props;
  return (
    <div className="banner-note warn" role="note" data-testid="unfinished">
      <strong>The record of a publish on this computer is damaged,</strong> so nobody can say what
      it was. Look at GitHub for a branch it may have left.
      <Details>
        {sentence(plan.broken ?? "")} The record is of commit <code>{plan.commit}</code>.
      </Details>
      <div className="dialog-actions">
        <button type="button" onClick={() => void session.finish(plan, "remove")}>
          Forget this record
        </button>
      </div>
    </div>
  );
}

/** A branch that a publish left without a pull request, as far as is known here: one sentence and
 * one main button. What went wrong when it was sent is under Details. */
function Unfinished(props: {
  plan: PublishPlan;
  session: PublishSession;
  failure: PublishFailure | null;
  onClose?: () => void;
}) {
  const { plan, session, failure } = props;
  const names = plan.files.map((f) => nameOf(versionOf(f))).join(", ");
  // Something was found in it since the yes: finishing it would only fail again.
  const stale = failure?.step === "review";
  return (
    <div data-testid="unfinished">
      {stale ? (
        <p data-testid="unfinished-stale">
          {names} was sent to GitHub but not finished. Something was found in it after it was
          approved. Take it back and publish it again with a new review.
        </p>
      ) : (
        <p>{names} was sent to GitHub but not finished.</p>
      )}
      <Details>
        <p>
          The branch <code>{plan.branch}</code> in {plan.repository}, without a pull request that is
          known here.
        </p>
        {failure ? (
          <p data-testid="unfinished-why">
            {FAILED[failure.step]} {STEPS[failure.step][1]}: {failure.message}
          </p>
        ) : null}
      </Details>
      {stale ? (
        <div className="dialog-actions">
          {props.onClose ? (
            <button type="button" onClick={props.onClose}>
              Close
            </button>
          ) : null}
          <button
            type="button"
            className="primary"
            onClick={() => void session.finish(plan, "remove")}
          >
            Take it back
          </button>
        </div>
      ) : (
        <div className="dialog-actions">
          <button type="button" onClick={() => void session.finish(plan, "remove")}>
            Take it back
          </button>
          {props.onClose ? (
            <button type="button" onClick={props.onClose}>
              Close
            </button>
          ) : null}
          <button
            type="button"
            className="primary"
            onClick={() => void session.finish(plan, "open")}
          >
            Finish publishing
          </button>
        </div>
      )}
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
  const [says, exactly] = STEPS[props.step];
  const late = props.step === "push" || props.step === "open";
  return (
    <>
      <Stages at={stageOf(props.step)} is="now" />
      <p role="status" data-testid="working">
        {says}
      </p>
      <Details>
        {exactly}
        <p className="said mono small" data-testid="publish-said">
          {props.said ?? ""}
        </p>
      </Details>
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

function Failed(props: { failure: PublishFailure; onBack: () => void; onClose: () => void }) {
  const f = props.failure;
  /** The problems of each file, and those of none. */
  const byFile = new Map<string, string[]>();
  for (const p of f.report?.problems ?? []) {
    const m = /^(\S+\/\S+\.json): ([\s\S]*)$/.exec(p);
    const [file, text] = m ? [m[1] as string, m[2] as string] : ["", p];
    byFile.set(file, [...(byFile.get(file) ?? []), text]);
  }
  const problems = f.report?.problems.length ?? 0;
  return (
    <>
      <Stages at={stageOf(f.step)} is="wrong" />
      <div className="error-note" role="alert" data-testid="publish-failed">
        <strong>It was not published.</strong>{" "}
        {problems
          ? `The checks found ${problems === 1 ? "a problem" : `${problems} problems`}:`
          : FAILED[f.step]}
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
          {file && byFile.size > 1 ? <strong>{nameOf(versionOf(file))}</strong> : null}
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ))}
      <Details>
        <p>
          {STEPS[f.step][1]}: {f.message}
        </p>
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
          <div data-testid="publish-log">
            <p className="muted small">
              What the check wrote last. It stays on this computer, and may contain text of your
              flows: look before you share it.
            </p>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text is scrolled by keyboard */}
            <pre tabIndex={0}>{f.log.join("\n")}</pre>
          </div>
        ) : null}
      </Details>
      <div className="dialog-actions">
        {problems ? (
          <>
            {/* A draft that came along with problems can be left out there. */}
            <button type="button" onClick={props.onBack}>
              Change what goes out
            </button>
            <button type="button" className="primary" onClick={props.onClose}>
              Back to the flow
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={props.onClose}>
              Close
            </button>
            <button type="button" className="primary" onClick={props.onBack}>
              Try again
            </button>
          </>
        )}
      </div>
    </>
  );
}
