/** After the yes: open on GitHub, live, or what it waits for. */
import { useEffect, useRef, useState } from "react";
import type { Host } from "../host.ts";
import type { MergeOrder, PublishMerge } from "./host.ts";
import { ProgressView, reachOf } from "./ProgressView.tsx";
import { Details, Row, Stages, sentence, useBrowser } from "./parts.tsx";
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
  const [open, notOpened] = useBrowser(host.publisher);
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
      {notOpened}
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
  /** Publishes it anew; why it cannot be, or null. */
  onAgain: () => Promise<string | null>;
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
  const [open, notOpened] = useBrowser(host.publisher);
  const [refused, setRefused] = useState<string | null>(null);
  const tell = async (how: MergeOrder) => setRefused(await session.tellMerge(pull, how));
  const onGitHub = () => open("pull", pull);
  if (merge.stage === "merged") {
    return <Reach looked={looked} host={host} merge={merge} onClose={onClose} />;
  }
  const notDone = (
    <>
      {refused ? (
        <div className="error-note" role="alert" data-testid="merge-refused">
          That was not done.
          <Details>{sentence(refused)}</Details>
        </div>
      ) : null}
      {notOpened}
    </>
  );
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
        <Row name="Reviewed commit">
          <code>{merge.commit}</code>
        </Row>
        <Row name="Opened with">
          {merge.opened ? <code>{merge.opened}</code> : "This is not known"}
        </Row>
        <Row name="Has now">{merge.head ? <code>{merge.head}</code> : "This is not known now"}</Row>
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
          <strong>The record of this publish on this computer is damaged,</strong> so it cannot be
          watched. Forgetting it leaves GitHub as it is.
        </div>
        <p>
          <button type="button" className="link" onClick={onGitHub}>
            See pull request #{pull}
          </button>
        </p>
        <Details>
          <p>{sentence(merge.why)}</p>
        </Details>
        {notDone}
        <div className="dialog-actions">
          {close}
          <button type="button" className="primary" onClick={() => void tell("forget")}>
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
          <strong>
            {merge.again ? "It is not watched now." : "The app doesn't watch it any more."}
          </strong>{" "}
          {sentence(merge.why)}
        </div>
        {details}
        {notDone}
        <div className="dialog-actions">
          {close}
          {merge.again ? (
            <button type="button" className="primary" onClick={() => void tell("resume")}>
              Watch it again
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={async () => setRefused(await props.onAgain())}
            >
              Publish it again
            </button>
          )}
        </div>
      </>
    );
  }
  const held = merge.blocked;
  const why = merge.why ? sentence(merge.why) : null;
  return (
    <>
      <Stages at="Publishing" is={held ? "asks" : "now"} />
      {held ? (
        <div className="banner-note warn" role="status" data-testid="merge-held">
          <strong>It is open on GitHub, and waits for people there.</strong> {why} {WHO}
        </div>
      ) : merge.unknown ? (
        <div className="banner-note warn" role="status" data-testid="merge-unknown">
          <strong>How it stands on GitHub is not known now.</strong> {why} The app asks again by
          itself. You can close this window.
        </div>
      ) : why === null ? (
        <p role="status" data-testid="merge-unseen">
          <strong>How it stands on GitHub was not looked at yet.</strong> The app does that by
          itself. You can close this window.
        </p>
      ) : (
        <p role="status" data-testid="merging">
          <strong>It is open on GitHub.</strong> {why} {WHO} You can close this window.
        </p>
      )}
      {details}
      {notDone}
      <div className="dialog-actions">
        <button type="button" onClick={() => void tell("stop")}>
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
