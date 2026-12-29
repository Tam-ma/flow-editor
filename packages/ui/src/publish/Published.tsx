/** Where a version that is published is in use. */
import type { Host } from "../host.ts";
import { ProgressView, reachOf } from "./ProgressView.tsx";
import { Details, Row, Stages, sentence, useBrowser } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { useProgress } from "./session.ts";

/** What came of a version that is published, and where it is in use. */
export function Published(props: {
  host: Host;
  versions: readonly PublishedVersion[];
  onClose: () => void;
}) {
  const { host } = props;
  const looked = useProgress(host.publisher, props.versions, true);
  const { progress } = looked;
  const merged = progress?.pull?.state === "merged";
  const reach = progress ? reachOf(progress, merged) : null;
  const pull = progress?.pull;
  const [open, notOpened] = useBrowser(host.publisher);
  return (
    <>
      {reach?.is === "published" || reach?.is === "published-unknown" ? (
        // Done, and not live: nothing is wrong, and nothing is waited for.
        <Stages at="Publishing" is="done" live />
      ) : reach?.is === "live" || merged ? (
        <Stages
          live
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
      {pull || reach?.note ? (
        <Details>
          <dl className="publish-plan">
            {pull ? (
              <Row name="Pull request">
                <button type="button" className="link" onClick={() => open("pull", pull.number)}>
                  #{pull.number}
                </button>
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
