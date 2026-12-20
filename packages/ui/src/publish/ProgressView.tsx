import type { PublishHost } from "./host.ts";
import {
  CHANNELS,
  type ChannelStatus,
  PRODUCT_NAME,
  type PublishProgress,
  type VersionProgress,
  type Where,
} from "./progress.ts";
import type { Looked } from "./session.ts";

type NotIn = Exclude<Where, { at: "active" }>;

export interface Reach {
  is: "live" | "going" | "failed" | "waiting" | "unknown";
  says: string;
  why?: string;
  /** The deploy run that says so. */
  run?: number;
}

/** Whether all of it is in use in production, as far as GitHub tells. */
export function reachOf(progress: PublishProgress, merged: boolean): Reach {
  const there = progress.versions.map(
    (v) => v.channels.find((c) => c.channel === "production")?.where,
  );
  const first = (at: NotIn["at"]) => there.find((w): w is NotIn => w?.at === at);
  const failed = first("failed");
  if (failed) {
    const run = failed.run === undefined ? {} : { run: failed.run };
    return { is: "failed", says: "It did not go live.", why: failed.why, ...run };
  }
  if (there.length && there.every((w) => w?.at === "active"))
    return { is: "live", says: "It is live." };
  if (first("deploying")) return { is: "going", says: "It is going live now." };
  const unknown = first("unknown");
  if (unknown)
    return { is: "unknown", says: "Nobody can say whether it is live.", why: unknown.why };
  const not = first("not-there");
  const says = merged ? "It is published, and not in use." : "It is not live.";
  return { is: "waiting", says, why: not?.why ?? "" };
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

/** Which version each product uses, in staging and in production. */
export function ProgressView(props: { looked: Looked; host: PublishHost }) {
  const { progress, error, at } = props.looked;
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
      )}
    </div>
  );
}
