import type { PublishHost } from "./host.ts";
import {
  CHANNELS,
  type ChannelStatus,
  PRODUCT_NAME,
  type PullStatus,
  type VersionProgress,
  type Where,
} from "./progress.ts";
import type { Looked } from "./session.ts";

const PULL: Record<PullStatus["state"], string> = {
  open: "open",
  draft: "a draft",
  merged: "merged",
  closed: "closed without a merge",
};
const CHECKS = { running: "checks are running", passed: "checks passed", failed: "checks failed" };
const REVIEW = { approved: "approved", changes: "changes are asked for", needed: "needs a review" };

function pullWords(p: PullStatus): string {
  const more =
    p.state === "open" || p.state === "draft"
      ? [
          p.checks ? CHECKS[p.checks] : "no checks yet",
          p.review ? REVIEW[p.review] : "not reviewed yet",
          ...(p.blocked ? [p.blocked] : []),
        ]
      : [];
  return [PULL[p.state], ...more].join(" · ");
}

const WHERE: Record<Where["at"], string> = {
  active: "In use",
  deploying: "Still deploying",
  failed: "Deploy failed",
  "not-there": "Not there",
  unknown: "Not known",
};
const LAST = { done: "worked", running: "is running", failed: "failed" };

const time = (iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
};

function ChannelCell(props: {
  version: VersionProgress;
  status: ChannelStatus;
  onRun: (run: number) => void;
}) {
  const { version: v, status: s, onRun } = props;
  const { where, active, last } = s;
  const run = "run" in where ? where.run : undefined;
  return (
    <td data-testid={`where-${v.id}-${s.channel}`} data-at={where.at}>
      <strong>{WHERE[where.at]}</strong>
      {"why" in where ? <div>{where.why}</div> : null}
      {run !== undefined ? (
        <button type="button" className="link" onClick={() => onRun(run)}>
          See the run
        </button>
      ) : null}
      <div className="muted small">
        {active === undefined
          ? "The version in use is not known"
          : active === null
            ? "No version is in use"
            : active === v.version
              ? null
              : `In use: ${active}`}
      </div>
      {last ? (
        <div className="muted small">
          {where.at === "deploying" && last.state !== "running"
            ? "The deploy before"
            : "Last deploy"}{" "}
          {time(last.at)}: {LAST[last.state]}
        </div>
      ) : null}
    </td>
  );
}

/** The pull request of a version, and which version each product uses. */
export function ProgressView(props: { looked: Looked; host: PublishHost }) {
  const { progress, error, at } = props.looked;
  const pull = progress?.pull;
  return (
    <div className="publish-progress">
      {error ? (
        <div className="error-note" role="alert">
          {error}
          {progress ? ` What follows is from ${at?.toLocaleTimeString()}.` : null}
        </div>
      ) : null}
      {!progress ? (
        error ? null : (
          <p className="muted">Asking GitHub…</p>
        )
      ) : (
        <>
          {pull ? (
            <p data-testid="pull" data-state={pull.state}>
              <button
                type="button"
                className="link"
                onClick={() => void props.host.open("pull", pull.number).catch(() => {})}
                title={pull.url}
              >
                Pull request #{pull.number}
              </button>{" "}
              is {pullWords(pull)}.
            </p>
          ) : (
            <p className="muted" data-testid="pull" data-state="none">
              The flows repository has no pull request with this version.
            </p>
          )}
          <table className="publish-where">
            <thead>
              <tr>
                <th>Version</th>
                {CHANNELS.map((c) => (
                  <th key={c}>{c === "staging" ? "Staging" : "Production"}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {progress.versions.map((v) => (
                <tr key={`${v.folder}/${v.id}`}>
                  <th scope="row">
                    <span className="mono">
                      {v.id} {v.version}
                    </span>
                    <div className="muted small">{PRODUCT_NAME[v.product] ?? v.product}</div>
                  </th>
                  {v.channels.map((s) => (
                    <ChannelCell
                      key={s.channel}
                      version={v}
                      status={s}
                      onRun={(run) => void props.host.open("run", run).catch(() => {})}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
