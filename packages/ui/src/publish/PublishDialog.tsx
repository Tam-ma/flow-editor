import { useEffect, useRef, useState } from "react";
import { trapTab } from "../focus.ts";
import type { Host } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import { sameText } from "../store.ts";
import { Confirm, nameOf } from "./Confirm.tsx";
import { type Changelog, Draft, type OpenFlow } from "./Draft.tsx";
import type {
  PublishFailure,
  PublishFate,
  PublishMerge,
  PublishOpened,
  PublishPlan,
  PublishStep,
  PullContents,
  PullRef,
  ReviewAgent,
  ReviewFinding,
} from "./host.ts";
import type { WithCallers } from "./LeftBehind.tsx";
import { Merging, Published } from "./Merging.tsx";
import { Details, Stages, sentence, stageOf, useBrowser } from "./parts.tsx";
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
  push: "Its branch could not be sent to GitHub.",
  open: "GitHub did not open it, or did not say so.",
};

/** What is known of its pull request, which is said before anything else. */
const FATE: Record<PublishFate, string> = {
  "not-opened": "No pull request was opened.",
  unknown: "It is not known whether its pull request was opened.",
  busy: "Another editor window is publishing now, so nothing was sent from here.",
};

const fateOf = (f: PublishFailure): PublishFate => f.fate ?? "not-opened";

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

const held = (m: PublishMerge) => m.stage === "waiting" && m.blocked;
/** GitHub has said that it is open. */
const seen = (m: PublishMerge) => m.stage === "waiting" && !m.unknown && m.why !== null;

const contentsOf = (commit: string | null | undefined, m: PublishMerge): PullContents =>
  !commit ? "unknown" : commit === m.commit ? "reviewed" : "other";
/** What a record says of its pull request: what it was opened with, and what it has now. */
const factsOf = (m: PublishMerge) => ({
  opened: contentsOf(m.opened, m),
  now: contentsOf(m.head, m),
});
/** Its record is whole, and not of a merge, which is looked at by its files. */
const hasFacts = (m: PublishMerge) => m.stage !== "merged" && m.commit !== "";
/** The review does not cover all of it, or nobody knows. */
const isDoubtful = (m: PublishMerge) => {
  if (!hasFacts(m)) return false;
  const { opened, now } = factsOf(m);
  return opened !== "reviewed" || now === "other";
};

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
      return left || job.state.fate === "unknown" ? "Not finished…" : "Not published…";
  }
  if (merges.some(held)) return "Not live yet…";
  if (left) return "Not finished…";
  if (merges.some((m) => m.stage === "stopped")) return "Not watched…";
  if (merges.some(seen)) return "Publishing…";
  if (merges.some((m) => m.stage !== "merged")) return "Sent to GitHub…";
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
  // Another editor may have opened, stopped or finished one since they were read.
  useEffect(() => void session.refresh(), [session]);
  const ref = useRef<HTMLDivElement>(null);
  const outcome = job?.state.state === "opened" ? job.state : null;
  const opened = outcome?.pull.number ?? null;
  const mine = (m: PublishMerge) => m.files.some((f) => f.path === target?.open.file);
  const merge =
    merges.find((m) => m.pull === (other ?? opened)) ??
    (job ? undefined : merges.find((m) => mine(m) && m.stage !== "merged"));
  // A job that goes on is not left yet, and one that opens it says so itself.
  const over = !job || ["failed", "exists", "settled", "cancelled"].includes(job.state.state);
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
  /** The record of what was published could not be removed: which one, and why. */
  const [kept, setKept] = useState<{ pull: number; why: string } | null>(null);
  const [closing, setClosing] = useState(false);
  /** What is over is done with; what is not goes on, and the button in the toolbar says so. */
  const close = async () => {
    if (merge?.stage === "merged" && kept?.pull !== merge.pull) {
      setClosing(true);
      const why = await session.tellMerge(merge.pull, "forget");
      setClosing(false);
      // It is said once: the next time it closes all the same.
      if (why !== null) return setKept({ pull: merge.pull, why });
    }
    session.clear();
    onClose();
  };
  if (nothing || closing) return null;
  const damaged = left.filter((p) => p.broken !== null);
  const unfinished = over ? left.filter((p) => p.broken === null) : [];
  const failed = job?.state.state === "failed" ? job.state : null;
  const isOf = (p: PublishPlan) => p.files[0] === job?.versions[0]?.file;
  // What came of the last one is said first, unless it is about what was left.
  const tells =
    job?.state.state === "settled" ||
    job?.state.state === "exists" ||
    (failed !== null && !unfinished.some(isOf));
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
          void close();
        }}
      >
        <h2 id="publish-title">{done ? shown : `Publish ${shown}`}</h2>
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
        {merge && kept?.pull === merge.pull ? (
          <div className="error-note" role="alert" data-testid="kept">
            <strong>Its record could not be removed from this computer,</strong> so it is shown
            again the next time.
            <Details>{sentence(kept.why)}</Details>
          </div>
        ) : null}
        {over && !merge
          ? damaged.map((plan) => (
              <Damaged key={plan.commit} host={host} plan={plan} session={session} />
            ))
          : null}
        {others.map((m) => (
          <OnItsWay key={m.pull} merge={m} onSee={() => setOther(m.pull)} />
        ))}
        {merge ? (
          isDoubtful(merge) || (outcome && other === null && hasFacts(merge)) ? (
            <Opened host={host} pull={merge} {...factsOf(merge)} />
          ) : null
        ) : outcome ? (
          <Opened host={host} {...outcome} />
        ) : null}
        {merge ? (
          <Merging
            key={merge.pull}
            host={host}
            session={session}
            merge={merge}
            versions={versions ?? job?.versions ?? []}
            onAgain={async () => {
              const refused = await session.tellMerge(merge.pull, "forget");
              if (refused === null) {
                setOther(null);
                session.clear();
              }
              return refused;
            }}
            onClose={() => void close()}
          />
        ) : unfinished.length && !tells ? (
          unfinished.map((plan, i) => (
            <Unfinished
              key={plan.commit}
              host={host}
              plan={plan}
              session={session}
              failure={isOf(plan) ? failed : null}
              again={job?.finishes ?? false}
              onClose={i === unfinished.length - 1 ? () => void close() : undefined}
            />
          ))
        ) : (
          <Part
            {...props}
            target={target}
            job={job}
            agents={agents}
            onBusy={setBusy}
            onClose={() => void close()}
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
        ? "is not watched now"
        : "is not watched any more"
      : seen(m)
        ? "is open on GitHub"
        : m.unknown
          ? "was sent to GitHub, and how it stands is not known now"
          : "was sent to GitHub, and how it stands was not looked at yet";

/** Another publish, from before. */
function OnItsWay(props: { merge: PublishMerge; onSee: () => void }) {
  const { merge } = props;
  const [first, ...more] = merge.files.map((f) => versionOf(f.path));
  return (
    <div
      className={
        held(merge) || merge.stage === "stopped" || isDoubtful(merge)
          ? "banner-note warn"
          : "banner-note"
      }
      role="note"
      data-testid="on-its-way"
    >
      {first ? nameOf(first) : `#${merge.pull}`}
      {more.length ? ` and ${more.length} more` : ""} {way(merge)}.{" "}
      {isDoubtful(merge) ? "It may have other contents than were reviewed. " : null}
      <button type="button" className="link" onClick={props.onSee}>
        See where it is
      </button>
    </div>
  );
}

/** The way to a pull request that is known by its number. */
const See = (props: { pull: number; open: ReturnType<typeof useBrowser>[0] }) => (
  <button type="button" className="link" onClick={() => props.open("pull", props.pull)}>
    See pull request #{props.pull}
  </button>
);

/** What a pull request has now, after what it was opened with. */
const NOW: Record<PullContents, string> = {
  reviewed: "It now has what was reviewed.",
  other: "It now has other contents, and the review doesn't cover them.",
  unknown: "What it has now is not known.",
};

const STANDING = {
  open: null,
  merged: "It is merged on GitHub already.",
  closed: "It was closed on GitHub without a merge. Its branch is left as it is.",
};

/** What a pull request was opened with, and what it has now: that may not be the same. */
function Opened(props: {
  host: Host;
  pull: PublishMerge | PullRef;
  opened: PullContents;
  now: PullContents;
  /** Only when no record says it. */
  standing?: PublishOpened["standing"];
  unnoted?: string | null;
}) {
  const { opened, now, unnoted } = props;
  const [open, notOpened] = useBrowser(props.host.publisher);
  const number = "number" in props.pull ? props.pull.number : props.pull.pull;
  const stands = props.standing ? STANDING[props.standing] : null;
  const see = <See pull={number} open={open} />;
  const data = { "data-testid": "opened", "data-contents": opened, "data-now": now };
  return (
    <>
      {opened === "reviewed" && now !== "other" ? (
        <p {...data}>
          Its pull request was opened, with what was reviewed.{" "}
          {now === "unknown" ? NOW.unknown : null} {stands} {see}
        </p>
      ) : (
        <div className="error-note" role="alert" {...data}>
          <strong>
            {opened === "other"
              ? "Its pull request was opened with other contents than were reviewed."
              : opened === "unknown"
                ? "It is not known with which contents its pull request was opened."
                : "Its pull request was changed after it was opened."}
          </strong>{" "}
          {NOW[now]} {stands}{" "}
          {props.standing === "merged"
            ? "Look at what was merged."
            : "Look at it before anybody merges it."}{" "}
          {see}
        </div>
      )}
      {unnoted ? (
        <div className="error-note" role="alert" data-testid="unnoted">
          <strong>It could not be noted on this computer, so the app doesn't follow it.</strong> To
          try that again, close this window and open it once more.
          <Details>{sentence(unnoted)}</Details>
        </div>
      ) : null}
      {notOpened}
    </>
  );
}

/** What came of clearing up what was left, when there is no pull request to follow. */
const SETTLED = {
  "taken-back":
    "It has no pull request, and its branch is not on GitHub any more. You can publish it again, with a new check and review.",
  already: "That was finished already, here or in another editor window.",
};

function Part(
  props: Props & {
    job: PublishJob | null;
    agents: readonly ReviewAgent[] | null;
    onBusy: (busy: boolean) => void;
  },
) {
  const { host, session, target, job, agents, onClose } = props;
  const state = job?.state;
  const [open, notOpened] = useBrowser(host.publisher);
  switch (state?.state) {
    case "working":
      return (
        <Working
          step={state.step}
          said={state.said}
          finishes={job?.finishes ?? false}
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
        <>
          {notOpened}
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
            onPull={(number) => open("pull", number)}
          />
        </>
      );
    }
    case "opened":
      return <Published host={host} versions={job?.versions ?? []} onClose={onClose} />;
    case "failed":
      return (
        <Failed host={host} failure={state} onBack={() => session.clear()} onClose={onClose} />
      );
    case "exists":
      return (
        <>
          <div className="banner-note warn" role="status" data-testid="exists">
            <strong>There is one already.</strong> An open pull request has these very files, so
            nothing was sent. <See pull={state.pull.number} open={open} />
          </div>
          {notOpened}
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
    case "settled":
    case "cancelled":
      return (
        <>
          <p role="status" data-testid={state.state}>
            {state.state === "settled"
              ? SETTLED[state.how]
              : "Cancelled. No pull request was opened, and nothing is left behind."}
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

/** Forgets what was left, on this computer only, and says when that was not done. */
function useForget(session: PublishSession, plan: PublishPlan) {
  const [refused, setRefused] = useState<string | null>(null);
  const forget = async () => setRefused(await session.forget(plan));
  const said =
    refused === null ? null : (
      <div className="error-note" role="alert" data-testid="not-forgotten">
        It was not forgotten.
        <Details>{sentence(refused)}</Details>
      </div>
    );
  return [forget, said] as const;
}

/** A record of a publish that is damaged, or that cannot be read now. */
function Damaged(props: { host: Host; plan: PublishPlan; session: PublishSession }) {
  const { plan, session } = props;
  const [open, notOpened] = useBrowser(props.host.publisher);
  const [forget, notForgotten] = useForget(session, plan);
  const damaged = Boolean(plan.mark);
  return (
    <div className="banner-note warn" role="note" data-testid="unfinished">
      {damaged ? (
        <>
          <strong>The record of a publish on this computer is damaged,</strong> so nobody can say
          what it was. It may have left a branch on GitHub, and forgetting the record leaves that as
          it is.
        </>
      ) : (
        <>
          <strong>The record of a publish on this computer cannot be read now.</strong> Nothing is
          done with it until it can be.
        </>
      )}{" "}
      <button type="button" className="link" onClick={() => open("branches", 0)}>
        See the branches on GitHub
      </button>
      {notOpened}
      <Details>
        {sentence(plan.broken ?? "")} The record is of commit <code>{plan.commit}</code>.
      </Details>
      {notForgotten}
      <div className="dialog-actions">
        {damaged ? (
          <button type="button" onClick={() => void forget()}>
            Forget this record
          </button>
        ) : (
          <button type="button" onClick={() => void session.refresh()}>
            Look again
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * A branch that a publish left, and no pull request that is known here. GitHub is asked for one,
 * and nothing is opened from what was noted. The branch is taken back only when no pull request was
 * asked for.
 */
function Unfinished(props: {
  host: Host;
  plan: PublishPlan;
  session: PublishSession;
  /** Why it was left, when that has just happened. */
  failure: PublishFailure | null;
  /** That was another look at it. */
  again: boolean;
  onClose?: () => void;
}) {
  const { plan, session, failure } = props;
  const [open, notOpened] = useBrowser(props.host.publisher);
  const [forget, notForgotten] = useForget(session, plan);
  const names = plan.files.map((f) => nameOf(versionOf(f))).join(", ");
  const asked = plan.attempted !== false;
  return (
    <div className="publish-part" data-testid="unfinished">
      {failure ? (
        <div className="error-note" role="alert" data-testid="unfinished-fate">
          {props.again ? "The app looked again. " : null}
          <strong>{FATE[fateOf(failure)]}</strong>{" "}
          {failure.step === "review"
            ? "Something was found in it after you said yes, so it needs a new review."
            : null}{" "}
          {failure.pull ? <See pull={failure.pull.number} open={open} /> : null}
        </div>
      ) : null}
      <p>
        {names} was sent to GitHub but not finished.{" "}
        {asked
          ? "Its pull request was asked for, and may be there or still come. The app can look for it now, and follows it when it is there. Until then its branch stays on GitHub. Forgetting it here leaves GitHub as it is."
          : "Its pull request was never asked for. The app can take its branch back, and you can publish it again, with a new check and review."}
      </p>
      <Details>
        <p>
          The branch <code>{plan.branch}</code> in {plan.repository}, without a pull request that is
          known here.
        </p>
        {failure ? (
          <p data-testid="unfinished-why">
            {STEPS[failure.step][1]}: {failure.message}
          </p>
        ) : null}
      </Details>
      {notOpened}
      {notForgotten}
      <div className="dialog-actions">
        {props.onClose ? (
          <button type="button" onClick={props.onClose}>
            Close
          </button>
        ) : null}
        {asked ? (
          <button type="button" onClick={() => void forget()}>
            Forget it here
          </button>
        ) : null}
        <button type="button" className="primary" onClick={() => void session.finish(plan)}>
          {asked ? "Look for it on GitHub" : "Take it back"}
        </button>
      </div>
    </div>
  );
}

function Working(props: {
  step: PublishStep;
  said: string | null;
  finishes: boolean;
  telling: boolean;
  onCancel: () => void;
  onClose: () => void;
}) {
  const [says, exactly] =
    props.finishes && props.step === "open"
      ? ["Asking GitHub what is there.", "Look for the pull request and the branch"]
      : STEPS[props.step];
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

function Failed(props: {
  host: Host;
  failure: PublishFailure;
  onBack: () => void;
  onClose: () => void;
}) {
  const f = props.failure;
  const fate = fateOf(f);
  const [open, notOpened] = useBrowser(props.host.publisher);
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
        <strong>{FATE[fate]}</strong>{" "}
        {problems
          ? `The checks found ${problems === 1 ? "a problem" : `${problems} problems`}:`
          : fate === "busy"
            ? "Try it again when that has ended."
            : f.pull
              ? "Its branch has one that this app does not know as its own."
              : FAILED[f.step]}{" "}
        {f.pull ? <See pull={f.pull.number} open={open} /> : null}
      </div>
      {notOpened}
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
