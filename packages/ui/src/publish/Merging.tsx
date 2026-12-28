/** After the yes: open on GitHub, live, or what it waits for. */
import { useEffect, useRef, useState } from "react";
import type { Host } from "../host.ts";
import type { PublishMerge } from "./host.ts";
import { ProgressView, reachOf } from "./ProgressView.tsx";
import { Details, Row, Stages, sentence } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { type Looked, type PublishSession, useProgress } from "./session.ts";

const CHECK = { yes: "passed", no: "failed", "not-yet": "is running", skipped: "was skipped" };

const NONE: readonly PublishedVersion[] = [];

/** Who merges it, and why the app does not. */
const WHO =
  "The app doesn't merge it, because one review here is not enough: people do that on GitHub, once its three reviews and its checks have passed.";

/** What came of a version that is published, and where it is in use. */
export function Published(props: {
  host: Host;
  versions: readonly PublishedVersion[];
  onClose: () => void;
}) {
  const looked = useProgress(props.host.publisher, props.versions, true);
  return <Reach looked={looked} host={props.host} onClose={props.onClose} />;
}

function Reach(props: { looked: Looked; host: Host; merge?: PublishMerge; onClose: () => void }) {
  const { looked, host, merge } = props;
  const { progress } = looked;
  const merged = merge?.stage === "merged" || progress?.pull?.state === "merged";
  const reach = progress ? reachOf(progress, merged) : null;
  const pull = progress?.pull;
  const open = (what: "pull" | "run", n: number) =>
    void host.publisher.open(what, n).catch(() => {});
  return (
    <>
      {reach?.is === "published" || reach?.is === "published-unknown" ? (
        // Done, and not live: nothing is wrong, and nothing is waited for.
        <Stages at="Publishing" is="done" />
      ) : reach?.is === "live" || merged ? (
        <Stages
          at="Live"
          is={reach?.is === "live" ? "done" : reach?.is === "failed" ? "wrong" : "now"}
        />
      ) : null}
      {reach ? (
        <p data-testid="reach" data-is={reach.is} role="status" className="publish-reach">
          <strong>{reach.says}</strong> {reach.why ? sentence(reach.why) : null}
        </p>
      ) : null}
      <ProgressView looked={looked} host={host.publisher} />
      {pull || merge || reach?.note ? (
        <Details>
          <dl className="publish-plan">
            {pull || merge ? (
              <Row name="Pull request">
                <button
                  type="button"
                  className="link"
                  onClick={() => open("pull", (pull?.number ?? merge?.pull) as number)}
                >
                  #{pull?.number ?? merge?.pull}
                </button>
              </Row>
            ) : null}
            {merge?.stage === "merged" ? (
              <Row name="Merged as">
                <code>{merge.merged}</code>
              </Row>
            ) : null}
            {reach?.note ? <Row name="The flows repository says">{reach.note}</Row> : null}
          </dl>
        </Details>
      ) : null}
      <div className="dialog-actions">
        <button type="button" onClick={looked.again} disabled={looked.looking}>
          {looked.looking ? "Looking…" : "Look again"}
        </button>
        {reach?.run !== undefined ? (
          <button type="button" onClick={props.onClose}>
            Close
          </button>
        ) : null}
        {reach?.run !== undefined ? (
          <button
            type="button"
            className="primary"
            onClick={() => open("run", reach.run as number)}
          >
            See what happened
          </button>
        ) : (
          <button type="button" className="primary" onClick={props.onClose}>
            Close
          </button>
        )}
      </div>
    </>
  );
}

/** A pull request that people merge on GitHub, and from there its way to where it is used. */
export function Merging(props: {
  host: Host;
  session: PublishSession;
  merge: PublishMerge;
  versions: readonly PublishedVersion[];
  /** Publishes it anew. */
  onAgain: () => void;
  onClose: () => void;
}) {
  const { host, session, merge, versions, onClose } = props;
  // Nothing is asked of GitHub about one that the person watches no more.
  const looked = useProgress(host.publisher, merge.stage === "stopped" ? NONE : versions, true);
  const { again } = looked;
  const was = useRef(merge.stage);
  useEffect(() => {
    if (was.current !== merge.stage) again();
    was.current = merge.stage;
  }, [merge.stage, again]);
  const { pull } = merge;
  const tell = (how: "stop" | "resume" | "forget") => void session.tellMerge(pull, how);
  const onGitHub = () => void host.publisher.open("pull", pull).catch(() => {});
  if (merge.stage === "merged") {
    return <Reach looked={looked} host={host} merge={merge} onClose={onClose} />;
  }
  const details = (
    <Details>
      <dl className="publish-plan" data-testid="merge-details">
        <Row name="Pull request">
          <button type="button" className="link" onClick={onGitHub}>
            #{pull}
          </button>
        </Row>
        <Row name="As">{merge.account}</Row>
        <Row name="Branch">
          <code>{merge.branch}</code>
        </Row>
        <Row name="Commit">
          <code>{merge.commit}</code>
        </Row>
        {merge.stage === "waiting" && merge.why ? <Row name="Now">{merge.why}</Row> : null}
        {merge.stage === "waiting" && merge.checks.length ? (
          <Row name="Checks">
            {merge.checks.map((c) => (
              <div key={c.name}>
                {c.name} {CHECK[c.passed]}
              </div>
            ))}
          </Row>
        ) : null}
      </dl>
    </Details>
  );
  const close = (
    <button type="button" onClick={onClose}>
      Close
    </button>
  );
  // A record that cannot be read says nothing that could be published again: it can be forgotten,
  // and its pull request closed.
  if (merge.stage === "stopped" && !merge.commit) {
    return <Damaged host={host} session={session} merge={merge} onClose={onClose} />;
  }
  if (merge.stage === "stopped") {
    return (
      <>
        <Stages at="Publishing" is="wrong" />
        <div className="error-note" role="alert" data-testid="stopped">
          <strong>{merge.again ? "It is not watched any more." : "It is not live."}</strong>{" "}
          {sentence(merge.why)}
        </div>
        {details}
        <div className="dialog-actions">
          {close}
          {merge.again ? (
            <button type="button" className="primary" onClick={() => tell("resume")}>
              Watch it again
            </button>
          ) : (
            <button type="button" className="primary" onClick={props.onAgain}>
              Publish it again
            </button>
          )}
        </div>
      </>
    );
  }
  const held = merge.stage === "waiting" && merge.blocked;
  // A record of an earlier version that was merging says no more than that, until GitHub is asked.
  const unknown = merge.stage === "merging" || merge.unknown === true;
  const why = merge.stage === "waiting" && merge.why ? sentence(merge.why) : null;
  return (
    <>
      <Stages at="Publishing" is={held ? "asks" : "now"} />
      {held ? (
        <div className="banner-note warn" role="status" data-testid="merge-held">
          <strong>It is open on GitHub, and waits for people there.</strong> {why} {WHO}
        </div>
      ) : unknown ? (
        <div className="banner-note warn" role="status" data-testid="merge-unknown">
          <strong>How it stands on GitHub is not known now.</strong> {why} The app asks again by
          itself. You can close this window.
        </div>
      ) : (
        <p role="status" data-testid="merging">
          <strong>It is open on GitHub.</strong> {why} {WHO} You can close this window.
        </p>
      )}
      {details}
      <div className="dialog-actions">
        <button type="button" onClick={() => tell("stop")}>
          Stop watching it
        </button>
        {held ? close : null}
        {held ? (
          <button type="button" className="primary" onClick={onGitHub}>
            See it on GitHub
          </button>
        ) : (
          <button type="button" className="primary" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </>
  );
}

/**
 * A record of a publish that cannot be read. With the number of its pull request, forgetting it
 * closes that on GitHub, when it is still open; one that was merged is not closed, and what became
 * of it is said. Without the number, the open pull requests can be looked at.
 */
function Damaged(props: {
  host: Host;
  session: PublishSession;
  merge: PublishMerge;
  onClose: () => void;
}) {
  const { host, session, merge, onClose } = props;
  const { pull } = merge;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const forget = () => void session.tellMerge(pull, "forget");
  const closeIt = async () => {
    setBusy(true);
    setRefused(null);
    const done = await session.closeMerge(pull);
    setBusy(false);
    setSaid(done.said);
    setRefused(done.refused);
  };
  const page = (what: "pull" | "pulls") => () =>
    void host.publisher.open(what, what === "pull" ? pull : 0).catch(() => {});
  // Closing it is what is left to do, until GitHub says it was merged, or it has no number.
  const closes = !!pull && said === null;
  return (
    <>
      <div className="error-note" role="alert" data-testid="stopped">
        <strong>The record of this publish on this computer is damaged,</strong> so it cannot be
        watched.{" "}
        {closes
          ? "Forgetting it closes its pull request on GitHub, if that is still open."
          : pull
            ? null
            : "Which pull request it was is not known here."}
      </div>
      {said ? (
        <p role="status" data-testid="close-said">
          {said}
        </p>
      ) : null}
      {refused ? (
        <div className="error-note" role="alert" data-testid="close-refused">
          The pull request could not be closed, so the record is kept.
          <Details>{sentence(refused)}</Details>
        </div>
      ) : null}
      <p>
        {pull ? (
          <button type="button" className="link" onClick={page("pull")}>
            Open pull request #{pull}
          </button>
        ) : (
          <button type="button" className="link" onClick={page("pulls")}>
            See the open pull requests
          </button>
        )}
      </p>
      <Details>{merge.stage === "stopped" ? <p>{sentence(merge.why)}</p> : null}</Details>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Close
        </button>
        {closes ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void closeIt()}>
            Forget and close the pull request
          </button>
        ) : (
          <button type="button" className="primary" onClick={forget}>
            Forget this record
          </button>
        )}
      </div>
    </>
  );
}
