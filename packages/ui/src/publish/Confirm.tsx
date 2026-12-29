/** The question before anything is sent: what it is, what the review found, and yes or no. */
import { useId, useState } from "react";
import type { PublishPlan, ReviewAgent, ReviewAnswers, ReviewFinding } from "./host.ts";
import { Details, Others, Row, Stages, sentence } from "./parts.tsx";
import { answersOf, withReasons } from "./review.ts";
import type { JobVersion } from "./session.ts";

/** The most changes of one version that are listed at once. */
const MOST = 6;

export const nameOf = (v: JobVersion) => `${v.title ?? v.id} ${v.version}`;

/** What changes, in the person's words and then one by one. */
function What(props: { of: JobVersion; first: boolean; named: boolean }) {
  const { of: v, first, named } = props;
  const changes = v.changes ?? [];
  const list = (some: readonly string[]) => (
    <ul>
      {some.map((c) => (
        <li key={c}>{c}</li>
      ))}
    </ul>
  );
  return (
    <section className="publish-what" data-testid={`what-${v.id}`}>
      {named ? <h3>{nameOf(v)}</h3> : null}
      {v.note ? <p className="note">{v.note}</p> : null}
      {first ? <p className="muted">This is its first version.</p> : list(changes.slice(0, MOST))}
      {!first && changes.length > MOST ? (
        <details>
          <summary>{changes.length - MOST} more changes</summary>
          {list(changes.slice(MOST))}
        </details>
      ) : null}
    </section>
  );
}

const things = (n: number) => (n === 1 ? "one thing" : `${n} things`);
const leftOver = (n: number) =>
  `${things(n)} from ${n === 1 ? "an earlier review is" : "earlier reviews are"} left`;

/** One thing the review found, next to the way to its step. */
function Finding(props: {
  of: ReviewFinding;
  where: string | null;
  onShow: (() => void) | null;
  reason: string | null;
  onReason: (text: string) => void;
}) {
  const { of: f, where, onShow } = props;
  const id = useId();
  const must = f.severity === "must_fix";
  return (
    <li className={must ? "finding must" : "finding"} data-testid="finding">
      <div className="finding-head">
        <span className="finding-kind">{must ? "Must be fixed" : "Note"}</span>
        {where ? <strong>{where}</strong> : null}
        {onShow ? (
          <button type="button" className="link" onClick={onShow}>
            Show it
          </button>
        ) : null}
      </div>
      <p>{f.message}</p>
      {f.change ? <p className="muted">{f.change}</p> : null}
      {f.earlier ? <p className="muted small">An earlier review found this.</p> : null}
      {must && props.reason !== null ? (
        <label htmlFor={id}>
          Why it goes out as it is
          <span className="muted small">
            What you write here will stand in the pull request. Check it: of what is private, the
            app takes out only the paths of your home and temporary folders, and what may be a
            sign-in in a web address.
          </span>
          <input
            id={id}
            value={props.reason}
            maxLength={300}
            onChange={(e) => props.onReason(e.target.value)}
            data-testid="finding-reason"
          />
        </label>
      ) : null}
    </li>
  );
}

export function Confirm(props: {
  plan: PublishPlan;
  versions: readonly JobVersion[];
  agents: readonly ReviewAgent[] | null;
  telling: boolean;
  /** The host still asks what was answered already: it may be cancelled all the same. */
  still: boolean;
  /** The file was changed after it was checked. */
  changed: boolean;
  /** What to say once the yes went to the host: then it asks nothing, until the host does. */
  sent: string | null;
  onClose: () => void;
  /** Where in its flow a finding is, in words; null when that is the whole flow. */
  whereIs: (f: ReviewFinding) => string | null;
  onYes: (answers: ReviewAnswers) => void;
  onReview: (agent: string) => void;
  /** Ends it, and shows what a finding is about. */
  onFix: (f: ReviewFinding) => void;
  onCancel: () => void;
  /** Ends it, to begin anew. */
  onAgain: () => void;
  onPull: (number: number) => void;
}) {
  const { plan, versions, telling, agents } = props;
  const { review } = plan;
  /** What ends it can be asked for again once that may have got lost; a yes cannot. */
  const ending = telling && !props.still;
  const [reasons, setReasons] = useState<ReadonlyMap<number, string>>(new Map());
  /** The person wants it out as it is, and is asked why. */
  const [anyway, setAnyway] = useState(false);
  const unreviewed = review.why !== null;
  /** What earlier reviews found was lost: only a review again can say what it was. */
  const lost = !!review.history;
  const musts = review.findings.filter((f) => f.severity === "must_fix");
  const notes = review.findings.filter((f) => f.severity === "note");
  const [must] = musts;
  /** What this review found itself, and what is left from those before. */
  const left = musts.filter((f) => f.earlier).length;
  const fresh = musts.length - left;
  const holds = lost || unreviewed || musts.length > 0;
  const answers = answersOf(review, reasons);
  /** The agent that made this review, or was to make it; another one only when it is not ready. */
  const same = agents?.find((a) => a.id === review.agent);
  const ready = same?.why === null ? same : agents?.find((a) => a.why === null);
  /** Named on the button, unless it is the one that is asked again. Without any there is no asking. */
  const who = ready ?? (review.agent ? undefined : agents?.[0]);
  const next = who?.id ?? review.agent;
  const several = versions.length > 1;
  const finding = (f: ReviewFinding) => {
    const i = review.findings.indexOf(f);
    return (
      <Finding
        key={i}
        of={f}
        where={props.whereIs(f)}
        onShow={() => props.onFix(f)}
        reason={anyway ? (reasons.get(i) ?? "") : null}
        onReason={(text) => setReasons(new Map(reasons).set(i, text))}
      />
    );
  };
  if (props.sent) {
    return (
      <>
        <Stages at="Publishing" is="now" />
        <p role="status" data-testid="sent">
          {props.sent}
        </p>
        <div className="dialog-actions">
          {props.still ? (
            <button type="button" onClick={props.onCancel}>
              Cancel
            </button>
          ) : null}
          <button type="button" onClick={props.onClose}>
            Go on in the background
          </button>
        </div>
      </>
    );
  }
  if (props.changed) {
    return (
      <>
        <div className="banner-note warn" role="note" data-testid="changed">
          You changed it after it was checked, so it has to be checked and reviewed again.
        </div>
        <div className="dialog-actions">
          <button type="button" className="primary" disabled={ending} onClick={props.onAgain}>
            Check it again
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <Stages at={holds ? "Reviewing" : "Publishing"} is={holds ? "wrong" : "asks"} />
      {plan.moved ? (
        <div className="banner-note warn" role="note" data-testid="moved">
          Somebody published something since you said yes, so yours was checked again. Please look
          once more.
        </div>
      ) : null}
      {plan.was ? (
        <div className="banner-note warn" role="note" data-testid="switched">
          Last time it was <strong>{plan.was}</strong>, and now <strong>{plan.account}</strong> is
          signed in to GitHub. Is that right?
        </div>
      ) : null}
      <Others of={plan.others} onPull={props.onPull} />
      {versions.map((v, i) => (
        <What key={v.file} of={v} named={several} first={plan.before[i] === null} />
      ))}
      <section className="publish-review" data-testid="review" aria-label="The review">
        {lost ? (
          <div className="banner-note warn" data-testid="review-lost">
            <strong>What reviews found could not be read or noted on this computer,</strong> so it
            cannot be published until it is reviewed again.
            <Details>{sentence(review.history ?? "")}</Details>
          </div>
        ) : null}
        {unreviewed ? (
          <div className="banner-note warn">
            <strong>
              {review.findings.length
                ? "This time nobody reviewed it, so it cannot be sent."
                : "Nobody has reviewed it, so it cannot be sent."}
            </strong>{" "}
            {sentence(review.why ?? "")}
            {review.findings.length ? " What is listed here was found by an earlier review." : null}
          </div>
        ) : must ? (
          <p>
            <strong>
              {review.name} found {fresh ? things(fresh) : "nothing new"} that must be fixed
              {left ? `, ${fresh ? "and" : "but"} ${leftOver(left)}` : null}.
            </strong>
          </p>
        ) : lost ? null : (
          <p className="publish-clean">
            <strong>{review.name} reviewed it, and found nothing that must be fixed.</strong>
          </p>
        )}
        {review.personal ? (
          <p className="muted small" data-testid="personal">
            {agents?.find((a) => a.id === review.agent)?.name ?? "The agent"} also uses your own
            settings on this computer, which may change what it finds.
          </p>
        ) : null}
        {review.findings.length ? (
          <ul className="findings">
            {musts.map(finding)}
            {notes.map(finding)}
          </ul>
        ) : null}
      </section>
      <p data-testid="sends">
        {holds && !anyway ? "Nothing has been sent yet. Publishing it" : "This"} opens a pull
        request on GitHub as{" "}
        {plan.account ? <strong>{plan.account}</strong> : "your GitHub account"}. The app doesn't
        merge it, because one review here is not enough: people merge it once its three reviews and
        its checks have passed.
      </p>
      <Details>
        <Plan
          plan={plan}
          text={withReasons(
            plan.body,
            musts.map((f) => reasons.get(review.findings.indexOf(f)) ?? ""),
          )}
        />
      </Details>
      <div className="dialog-actions">
        <button type="button" onClick={props.onCancel} disabled={ending}>
          Cancel
        </button>
        {must && !lost && !unreviewed ? (
          <button
            type="button"
            onClick={() => (anyway && answers ? props.onYes(answers) : setAnyway(true))}
            disabled={telling || (anyway && !answers)}
            data-testid="publish-anyway"
          >
            {anyway ? "Open it anyway" : "Open it anyway…"}
          </button>
        ) : null}
        {lost ? (
          <button
            type="button"
            className="primary"
            onClick={() => next && props.onReview(next)}
            disabled={telling || !next}
            data-testid="publish-review"
          >
            {who && who !== same ? `Review it again with ${who.name}` : "Review it again"}
          </button>
        ) : must && !unreviewed ? (
          <button
            type="button"
            className="primary"
            onClick={() => props.onFix(must)}
            disabled={ending}
            data-testid="publish-fix"
          >
            Fix it
          </button>
        ) : unreviewed ? (
          <button
            type="button"
            className="primary"
            onClick={() => next && props.onReview(next)}
            disabled={telling || !next}
            data-testid="publish-review"
          >
            {who ? `Review it with ${who.name}` : "Try the review again"}
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            onClick={() => answers && props.onYes(answers)}
            disabled={telling}
            data-testid="publish-yes"
          >
            Open the pull request
          </button>
        )}
      </div>
    </>
  );
}

/** All that is about to be sent. The host cleans a reason once more. */
function Plan(props: { plan: PublishPlan; text: string }) {
  const { plan } = props;
  const { review } = plan;
  return (
    <dl className="publish-plan" data-testid="plan">
      <Row name="Repository">{plan.repository}</Row>
      <Row name="Commit by">{plan.author}</Row>
      <Row name="Commit">
        <code>{plan.commit}</code>
      </Row>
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
        <pre tabIndex={0}>{props.text}</pre>
      </Row>
      <Row name="Checked with">
        {plan.checks
          .map((c) => `${c.repository} ${c.product} (${c.commit.slice(0, 10)})`)
          .join(", ") || "the flows repository's own rules"}
      </Row>
      {review.model ? (
        <Row name="Reviewed by">
          {review.name}, {review.model}
        </Row>
      ) : null}
      {review.details.length ? (
        <Row name="What the agent wrote">
          <p className="muted small">It stays on this computer. Look before you share it.</p>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text is scrolled by keyboard */}
          <pre tabIndex={0} data-testid="review-details">
            {review.details.join("\n")}
          </pre>
        </Row>
      ) : null}
    </dl>
  );
}
