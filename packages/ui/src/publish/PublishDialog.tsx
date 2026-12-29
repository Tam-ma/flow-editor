import { type ReactNode, useEffect, useRef, useState } from "react";
import { trapTab } from "../focus.ts";
import type { Host } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import { sameText } from "../store.ts";
import { useTyping } from "../typing.ts";
import { Confirm, nameOf } from "./Confirm.tsx";
import { type Changelog, Draft, type OpenFlow, type Typed, UNTYPED } from "./Draft.tsx";
import type {
  PublishFailure,
  PublishFate,
  PublishNote,
  PublishOpened,
  PublishStep,
  ReviewAgent,
  ReviewFinding,
} from "./host.ts";
import type { WithCallers } from "./LeftBehind.tsx";
import {
  Earlier,
  Forgotten,
  Gone,
  LOOK_FIRST,
  Note,
  openedAs,
  SeeBranch,
  SeePull,
} from "./Notes.tsx";
import { Published } from "./Published.tsx";
import { Details, OpenPoints, Stages, sentence, stageOf, useBrowser } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { placeIn } from "./review.ts";
import {
  blocks,
  isIn,
  mayGoOn,
  type PublishJob,
  type PublishSession,
  useGoesOn,
  useLeft,
  useOpenPoints,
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
  prepare: "The pull request could not be prepared.",
  push: "Sending its branch to GitHub did not end well.",
  open: "Opening it on GitHub did not end well.",
};

/** Why nothing more is said of one that the host does not know any more. */
const LOST = "The app doesn't know this publish any more, so it can't say how it went on.";

/** What is known of its pull request, which is said before anything else. */
const FATE: Record<PublishFate, string> = {
  "not-opened": "No pull request was opened.",
  "no-pull": "No pull request was opened. The branch may be on GitHub.",
  unknown: "It is not known whether its pull request was opened.",
  busy: "The notes on this computer are in use right now, so nothing was sent.",
  held: "This window sent nothing: a publish with this version was started before.",
};

const fateOf = (f: PublishFailure): PublishFate => f.fate ?? "not-opened";

/** Whether something of it may be on GitHub: the way there is shown with it. */
const isOpen = (f: PublishFailure) => ["unknown", "no-pull"].includes(fateOf(f));

/** What is done at each step of the host: in short, and what exactly. */
const STEPS: Record<PublishStep, [says: string, exactly: string]> = {
  tools: ["Getting ready.", "Look for the programs"],
  "sign-in": ["Getting ready.", "Sign in to GitHub"],
  fetch: ["Getting the newest flows.", "Fetch main and look for the version there"],
  check: ["Running the checks. This may take some minutes.", "Run the flows repository's checks"],
  review: ["A coding agent reads what you changed. This may take some minutes.", "Review it"],
  prepare: ["Preparing the pull request.", "Prepare the pull request"],
  push: ["Sending it to GitHub.", "Push the branch"],
  open: ["Sending it to GitHub.", "Open the pull request"],
};

/** The words on the button that opens the dialog. */
export function publishLabel(
  job: PublishJob | null,
  published: boolean,
  left: readonly PublishNote[],
  goesOn: boolean,
): string {
  if (goesOn) return "Publishing…";
  // A note doesn't always know how it ended. One that another window may be at isn't over at all.
  const noted = left.some((n) => n.place === "unfinished" && !mayGoOn(n));
  switch (job?.state.state) {
    case "working":
      return "Publishing…";
    case "confirm":
      return job.sent ? "Publishing…" : "Confirm…";
    case "failed":
      return noted || isOpen(job.state) ? "Look on GitHub…" : "Not published…";
  }
  if (noted) return "Look on GitHub…";
  if (job?.state.state === "opened") return "Pull request…";
  return published ? "Deploys…" : "Publish…";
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
  /** The text of a file that is open, by its path in the flows repository. */
  textOf: (file: string) => string | undefined;
  /** Shows what a finding is about, in the flow. */
  onShow: (finding: ReviewFinding) => void;
  onClose: () => void;
}

/** Publishes the version that is open, up to its pull request; or shows where it is in use. */
export function PublishDialog(props: Props) {
  const { host, session, onClose } = props;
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
  /** One that was started before the window was loaded again: there is only its note to show. */
  const goesOn = useGoesOn(session);
  const points = useOpenPoints(session);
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
  /** What was written for the draft: it stays while something else is shown in its place. */
  const [typed, setTyped] = useState(UNTYPED);
  const opened = job?.state.state === "opened";
  if (opened && typed !== UNTYPED) setTyped(UNTYPED);
  // Notes not in a flow's changelog, and the line said of the publish, live only here.
  useTyping(
    typed.line !== null || Object.values(typed.notes).some((n) => n.trim() !== ""),
    "The publish's notes",
  );
  const [openPage, notOpened] = useBrowser(host.publisher);
  const ref = useRef<HTMLDivElement>(null);
  /** The notes that were just forgotten in this window, which is said. */
  const [forgotten, setForgotten] = useState<readonly PublishNote[]>([]);
  // A publish that goes on is not left.
  const over = job ? !["working", "confirm"].includes(job.state.state) : !goesOn;
  const about = job ? job.versions[0] : target?.open;
  const versions = job?.versions ?? (target ? [target.open] : []);
  const isNow = (n: PublishNote) => n.place === "unfinished" || blocks(n);
  const unfinished = over ? left.filter(isNow) : [];
  /** The note that held it, until the person goes on. */
  const [stopped, setStopped] = useState<PublishNote | null>(null);
  /** The note of this very publish, by its number: another one may be of the same commit. */
  const mine = unfinished.find((n) => !!job && n.publish === job.id);
  /**
   * Whether a note is still the one that held it, as far as it says which one it is; or their whole
   * folder, with that one in it.
   */
  const isStopped = (n: PublishNote) =>
    !!stopped &&
    n.place === stopped.place &&
    (n.id === "" ||
      (n.name === stopped.name && (n.publish ?? stopped.publish) === stopped.publish));
  /**
   * That; or the one with any of these versions, which holds them; or that very one, when nobody can
   * read any more what it has. One that was opened is held by none.
   */
  const named =
    mine ?? (opened ? undefined : unfinished.find((n) => versions.some((v) => isIn(n, v))));
  const own = named ?? unfinished.find(isStopped);
  const failed = job?.state.state === "failed" ? job.state : null;
  /**
   * Its note comes first: this version is not published again before that is forgotten. Another
   * one's never takes the place of a failure that leads to GitHub: only its own note does that too.
   */
  const holds =
    !!own &&
    (failed
      ? isOpen(failed)
        ? !!mine
        : fateOf(failed) !== "busy"
      : !job && !!target && !target.open.published);
  if (holds && named && named.publish !== stopped?.publish) {
    setStopped(named);
    // What was done with another one is not said of this one.
    setForgotten([]);
  }
  // The person goes on from there: a draft asks GitHub, and forgetting a note never does.
  const ended = !!stopped && !own && over;
  const state = holds
    ? "noted"
    : ended
      ? "forgotten"
      : (job?.state.state ??
        (target?.open.published ? "published" : goesOn ? "going-on" : target ? "draft" : "left"));
  // Each part of it starts with the focus on the dialog, not on what is gone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another state is another part
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, [state, job?.sent]);
  // A publish of another flow, done with, leaves nothing to show.
  const nothing =
    !job &&
    !goesOn &&
    !target &&
    !left.length &&
    !points.all.length &&
    !points.unread &&
    !forgotten.length &&
    !ended;
  useEffect(() => {
    if (nothing) onClose();
  }, [nothing, onClose]);
  const shown = about ? nameOf(about) : "Publish";
  const close = () => {
    session.clear();
    onClose();
  };
  if (nothing) return null;
  const notes = {
    host,
    session,
    onForgotten: (note: PublishNote) => {
      setForgotten((all) => [...all, note]);
      // Only where the person has to go on next: a draft that comes back asks GitHub.
      if (job && note === own && holds) session.clear(job.id);
    },
  };
  // How a pull request was opened is said by the publish itself.
  const others = unfinished.filter((n) => n !== own);
  /** What this publish came to is said before any note. */
  const outcome = over && !!job && !holds && !ended;
  const rest = (
    <>
      {forgotten.length && over && !ended ? <Forgotten /> : null}
      {own && state !== "opened" ? (
        <Note
          {...notes}
          note={own}
          none={own === mine && !!failed && ["no-pull", "not-opened"].includes(fateOf(failed))}
          changed={failed?.changed}
        >
          {holds && !own.busy && !own.broken ? (
            <p>This version is not published from here again before its note is forgotten.</p>
          ) : null}
          {holds && failed ? (
            <Details>
              {STEPS[failed.step][1]}: {failed.message}
            </Details>
          ) : null}
        </Note>
      ) : null}
      {others.map((note) => (
        <Note key={`${note.place} ${note.id}`} {...notes} note={note} />
      ))}
      {over ? <Earlier {...notes} notes={left.filter((n) => !isNow(n))} /> : null}
      <OpenPoints points={points} onAgain={() => void session.readPoints()} />
    </>
  );
  const done = state === "published" || state === "opened" || !about;
  const title = state === "going-on" ? "Publish" : done ? shown : `Publish ${shown}`;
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
        <h2 id="publish-title">{title}</h2>
        {goesOn ? (
          <div className="banner-note" role="status" data-testid="going-on">
            <strong>A publish is still going on.</strong> It was started before this window was
            loaded again, so its steps can't be shown here. The app looks again by itself. Once it
            is over, look on GitHub for its pull request.{" "}
            <SeeBranch branch={null} open={openPage} />
          </div>
        ) : null}
        {notOpened}
        {job?.refused ? (
          <div className="error-note" role="alert">
            That was not done.
            <Details>{sentence(job.refused)}</Details>
          </div>
        ) : null}
        {job?.unread && !over ? (
          <div className="banner-note warn" role="status" data-testid="unread">
            <strong>How far it is cannot be read now.</strong> It may go on all the same. The app
            looks again by itself.
            <Details>{sentence(job.unread)}</Details>
          </div>
        ) : null}
        {(holds || ended) && failed ? (
          <div className="error-note" role="alert" data-testid="publish-failed">
            {/* The note may be of another window's publish, which did open one. */}
            <strong>
              {fateOf(failed) === "not-opened"
                ? "This window opened no pull request."
                : FATE[fateOf(failed)]}
            </strong>
            {failed.lost ? ` ${LOST}` : null}
            <NotNoted of={failed} />
          </div>
        ) : null}
        {!ended ? null : forgotten.some(isStopped) ? (
          <Forgotten />
        ) : (
          <Gone host={host} branch={stopped.branch} />
        )}
        {outcome ? null : rest}
        {holds || state === "going-on" ? (
          <div className="dialog-actions">
            <button type="button" className="primary" onClick={close}>
              Close
            </button>
          </div>
        ) : ended ? (
          <div className="dialog-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setStopped(null);
                setForgotten([]);
              }}
            >
              Go on
            </button>
          </div>
        ) : (
          <Part
            {...props}
            target={target}
            notes={unfinished}
            job={job}
            agents={agents}
            after={outcome ? rest : null}
            typed={typed}
            onTyped={setTyped}
            onBusy={(busy) => {
              setBusy(busy);
              // What was done before is not said of the publish that starts now.
              if (busy) setForgotten([]);
            }}
            onClose={close}
          />
        )}
      </div>
    </div>
  );
}

/** What is said of a note that is there and can be read, and may be gone after a crash. */
const UNSURE = "the app couldn't confirm that the note was saved on this computer";

/** What is said when the note is as it should be, and the one before it is still there too. */
const COPIED =
  "An older copy of the note could not be removed, and nothing can be published while it is there. Below you see where it is. Move it to another folder yourself, and then look again.";

/**
 * That the note does not say that no pull request was opened, or may not say it for long; or, when
 * nobody knows that, that it is not there as it should be.
 */
const NotNoted = ({ of }: { of: PublishFailure }) =>
  of.unnoted ? (
    <div data-testid="unnoted">
      {fateOf(of) === "unknown"
        ? of.unnoted.unsure
          ? `This publish was noted, but ${UNSURE}, so later nothing here may say that it was started.`
          : of.unnoted.copied
            ? "This publish was noted."
            : of.unnoted.unread
              ? "Its note on this computer could not be read, so nobody can say whether it is as it should be. Look on GitHub before you publish it again."
              : "Its note on this computer is missing or was changed, so later nothing here may say that this publish was started. Look on GitHub before you publish it again."
        : of.unnoted.unsure
          ? `That was noted, but ${UNSURE}, so later it may not say it.`
          : of.unnoted.copied
            ? "That was noted."
            : "That could not be noted on this computer, so later the note will not say it."}
      {of.unnoted.copied ? ` ${COPIED}` : null}
      <Details>{sentence(of.unnoted.why)}</Details>
    </div>
  ) : null;

/** Its pull request was opened: with what was reviewed, or with a warning. */
function Opened(props: {
  host: Host;
  outcome: PublishOpened;
  after: ReactNode;
  onClose: () => void;
}) {
  const { pull, contents, stranger, unnoted } = props.outcome;
  const [open, notOpened] = useBrowser(props.host.publisher);
  const good = contents === "reviewed" && !stranger;
  return (
    <>
      {good ? null : (
        <div className="error-note" role="alert" data-testid="opened" data-contents={contents}>
          <strong>Its pull request was {openedAs(props.outcome)}</strong> Look at it before anybody
          merges it.
        </div>
      )}
      <Stages at="Publishing" is={good ? "done" : "wrong"} />
      {good ? (
        <p role="status" data-testid="opened" data-contents={contents}>
          <strong>Its pull request was opened, with what was reviewed.</strong> The app does nothing
          more with it: people merge it on GitHub, once its three reviews and its checks have
          passed.
        </p>
      ) : null}
      {unnoted ? (
        <div className="error-note" role="alert" data-testid="unnoted">
          {good
            ? "Its note could not be removed from this computer, so it is shown again."
            : unnoted.unsure
              ? `What was opened was noted, but ${UNSURE}.`
              : unnoted.copied
                ? "What was opened was noted."
                : "What was opened could not be noted on this computer."}
          {unnoted.copied ? ` ${COPIED}` : null}
          <Details>{sentence(unnoted.why)}</Details>
        </div>
      ) : null}
      {notOpened}
      {props.after}
      <div className="dialog-actions">
        <button type="button" onClick={props.onClose}>
          Close
        </button>
        <button type="button" className="primary" onClick={() => open("pull", pull.number)}>
          See pull request #{pull.number}
        </button>
      </div>
    </>
  );
}

function Part(
  props: Props & {
    job: PublishJob | null;
    agents: readonly ReviewAgent[] | null;
    notes: readonly PublishNote[];
    /** The notes, which come after what a publish came to. */
    after: ReactNode;
    typed: Typed;
    onTyped: (change: (was: Typed) => Typed) => void;
    onBusy: (busy: boolean) => void;
  },
) {
  const { host, session, target, job, agents, after, onClose } = props;
  const state = job?.state;
  const [open, notOpened] = useBrowser(host.publisher);
  switch (state?.state) {
    case "working":
      return (
        <Working
          step={state.step}
          said={state.said}
          telling={job?.telling ?? false}
          still={job?.still ?? false}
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
        <>
          {notOpened}
          <Confirm
            key={state.plan.ask}
            plan={state.plan}
            versions={versions}
            agents={agents}
            telling={job?.telling ?? false}
            still={job?.still ?? false}
            changed={changed}
            sent={!job?.sent ? null : job.unread ? FATE.unknown : STEPS.push[0]}
            onClose={onClose}
            whereIs={(f) => whereIs(target?.from, versions, f)}
            onYes={(answers) => void session.confirm(answers)}
            onReview={(agent) => {
              // The host takes this one from now on.
              props.onTyped((was) => ({ ...was, picked: agent }));
              void session.review(agent);
            }}
            onFix={async (f) => {
              if (!(await session.giveUp())) return;
              onClose();
              props.onShow(f);
            }}
            onCancel={() => void session.cancel()}
            onAgain={() => void session.giveUp()}
            onPull={(number) => open("pull", number)}
          />
        </>
      );
    }
    case "opened":
      return <Opened host={host} outcome={state} after={after} onClose={onClose} />;
    case "failed":
      return (
        <Failed
          failure={state}
          open={open}
          after={
            <>
              {notOpened}
              {after}
            </>
          }
          onBack={() => session.clear()}
          onClose={onClose}
        />
      );
    case "exists":
      return (
        <>
          <div className="banner-note warn" role="status" data-testid="exists">
            {state.pull ? (
              <>
                <strong>There is one already.</strong> An open pull request has these very files, so
                nothing was sent. <SeePull pull={state.pull.number} open={open} />
              </>
            ) : (
              <>
                <strong>Its branch is on GitHub already,</strong> so nothing was sent. It may be
                left from before, or somebody may be publishing it right now. {LOOK_FIRST}{" "}
                <SeeBranch branch={state.branch} open={open} />
              </>
            )}
          </div>
          {notOpened}
          {after}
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
    case "cancelled":
      return (
        <>
          <p role="status" data-testid="cancelled">
            Cancelled. This window opened no pull request, and left nothing behind.
          </p>
          {after}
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
      notes={props.notes}
      typed={props.typed}
      onTyped={props.onTyped}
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

function Working(props: {
  step: PublishStep;
  said: string | null;
  telling: boolean;
  /** It goes on though it was told to end: it may be told again. */
  still: boolean;
  onCancel: () => void;
  onClose: () => void;
}) {
  const [says, exactly] = STEPS[props.step];
  const late = props.step === "push" || props.step === "open";
  return (
    <>
      <Stages at={stageOf(props.step)} is="now" unsure={props.step === "prepare"} />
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
        <button
          type="button"
          onClick={props.onCancel}
          disabled={late || (props.telling && !props.still)}
        >
          Cancel
        </button>
        <button type="button" onClick={props.onClose}>
          Go on in the background
        </button>
      </div>
    </>
  );
}

function Failed(props: {
  failure: PublishFailure;
  open: ReturnType<typeof useBrowser>[0];
  after: ReactNode;
  onBack: () => void;
  onClose: () => void;
}) {
  const f = props.failure;
  const fate = fateOf(f);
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
      <Stages at={stageOf(f.step)} is="wrong" unsure={f.step === "prepare"} />
      <div className="error-note" role="alert" data-testid="publish-failed">
        <strong>{FATE[fate]}</strong>{" "}
        {problems
          ? `The checks found ${problems === 1 ? "a problem" : `${problems} problems`}:`
          : fate === "busy"
            ? "Try again."
            : fate === "held"
              ? null
              : f.refused
                ? sentence(f.message)
                : f.lost
                  ? LOST
                  : FAILED[f.step]}
        <NotNoted of={f} />
        {/* There may be no note to lead there. */}
        {isOpen(f) ? (
          <>
            {" "}
            <SeeBranch branch={f.branch ?? null} open={props.open} />
          </>
        ) : null}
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
          {f.refused ? null : `${STEPS[f.step][1]}: `}
          {f.message}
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
      {props.after}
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
