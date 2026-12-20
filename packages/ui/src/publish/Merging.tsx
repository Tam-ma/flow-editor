/** After the yes: on its way, live, or what holds it. */
import { useEffect, useRef } from "react";
import type { Host } from "../host.ts";
import type { PublishMerge } from "./host.ts";
import { ProgressView, reachOf } from "./ProgressView.tsx";
import { Details, Row, Stages, sentence } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { type Looked, type PublishSession, useProgress } from "./session.ts";

const CHECK = { yes: "passed", no: "failed", "not-yet": "is running", skipped: "was skipped" };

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

/** A pull request on its way into main, and from there to where it is used. */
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
  const looked = useProgress(host.publisher, versions, true);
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
  // A record that cannot be read says nothing that could be published again: it can be forgotten.
  if (merge.stage === "stopped" && !merge.commit) {
    return (
      <>
        <div className="error-note" role="alert" data-testid="stopped">
          <strong>The record of this publish on this computer is damaged,</strong> so it is not
          merged by itself. Its pull request may still be open on GitHub.
        </div>
        <Details>
          <p>{sentence(merge.why)}</p>
          <button type="button" className="link" onClick={onGitHub}>
            #{pull}
          </button>
        </Details>
        <div className="dialog-actions">
          {close}
          <button type="button" className="primary" onClick={() => tell("forget")}>
            Forget this record
          </button>
        </div>
      </>
    );
  }
  if (merge.stage === "stopped") {
    return (
      <>
        <Stages at="Publishing" is="wrong" />
        <div className="error-note" role="alert" data-testid="stopped">
          <strong>It is not live.</strong> {sentence(merge.why)}
        </div>
        {details}
        <div className="dialog-actions">
          {close}
          {merge.again ? (
            <button type="button" className="primary" onClick={() => tell("resume")}>
              Go on with it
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
  return (
    <>
      <Stages at="Publishing" is={held ? "wrong" : "now"} />
      {held ? (
        <div className="banner-note warn" role="status" data-testid="merge-held">
          <strong>It waits for somebody on GitHub.</strong> {sentence(merge.why ?? "")} It goes on
          by itself after that.
        </div>
      ) : (
        <p role="status" data-testid="merging">
          <strong>
            {merge.stage === "merging"
              ? "GitHub is taking it in."
              : "It is on GitHub, and waits for the checks there."}
          </strong>{" "}
          It is published by itself when they are green. You can close this window. If you quit the
          app, it goes on when you open it again.
        </p>
      )}
      {details}
      <div className="dialog-actions">
        <button type="button" onClick={() => tell("stop")} disabled={merge.stage === "merging"}>
          Stop it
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
