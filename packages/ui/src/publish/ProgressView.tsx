import type { PublishHost } from "./host.ts";
import { Details, useBrowser } from "./parts.tsx";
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
  /**
   * `published`: deployed, and its product does not read it yet. `published-unknown`: deployed, and
   * nothing says whether its product reads it.
   */
  is: "live" | "published" | "published-unknown" | "going" | "failed" | "waiting" | "unknown";
  says: string;
  why?: string;
  /** What `flows.json` says of why a product does not read it: for Details. */
  note?: string;
  /** The deploy run that says so. */
  run?: number;
}

/** Who uses what is deployed to a product, and whether that is several. */
const USERS: Record<string, [who: string, several: boolean]> = {
  brain: ["Brain's servers", true],
  desktop: ["the Desktop app", false],
  lite: ["Lite", false],
};
const usersOf = (product: string) => USERS[product] ?? [product, false];
const first = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whether all of it is in use in production, as far as GitHub and `flows.json` tell. */
export function reachOf(progress: PublishProgress, merged: boolean): Reach {
  const { versions } = progress;
  // A product that does not read what is published has it once it is on main, deployed or not.
  const notUsed = versions.filter((v) => v.use.reads === false && v.merged);
  const rest = versions.filter((v) => !notUsed.includes(v));
  const there = rest.map((v) => v.channels.find((c) => c.channel === "production")?.where);
  const at = (is: NotIn["at"]) => there.find((w): w is NotIn => w?.at === is);
  const failed = at("failed");
  if (failed) {
    const run = failed.run === undefined ? {} : { run: failed.run };
    return { is: "failed", says: "Its deploy failed.", why: failed.why, ...run };
  }
  if (versions.length && there.every((w) => w?.at === "active")) {
    const products = (of: readonly (typeof versions)[number][]) => [
      ...new Set(of.map((v) => v.product)),
    ];
    const not = products(notUsed).map(usersOf);
    const unknown = products(rest.filter((v) => v.use.reads === null)).map(usersOf);
    const said = not.map(
      ([who, several]) => `${first(who)} ${several ? "don't" : "doesn't"} use it yet.`,
    );
    if (unknown.length) {
      const who = unknown.map(([w]) => w).join(" or ");
      const several = unknown.length > 1 || unknown.some(([, s]) => s);
      said.push(`We can't tell whether ${who} ${several ? "use" : "uses"} it yet.`);
    }
    if (said.length) {
      const note = notUsed.find((v) => v.use.note)?.use.note;
      const is = not.length ? "published" : "published-unknown";
      return { is, says: "Published.", why: said.join(" "), ...(note ? { note } : {}) };
    }
    const [one, ...more] = versions;
    return {
      is: "live",
      says: one && !more.length ? `It is live: version ${one.version}.` : "It is live.",
    };
  }
  if (at("deploying")) return { is: "going", says: "It is being deployed now." };
  const unsure = at("unknown");
  if (unsure)
    return { is: "unknown", says: "Nobody can say whether it is deployed.", why: unsure.why };
  const not = at("not-there");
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
    <td
      data-testid={`where-${v.id}-${s.channel}`}
      data-at={where.at}
      data-used={v.use.reads === true ? "yes" : "not-known"}
    >
      <strong>
        {where.at !== "active"
          ? WHERE[where.at]
          : v.use.reads === true
            ? "In use"
            : v.use.reads === false
              ? "Deployed, not used yet"
              : "Deployed"}
      </strong>
      {"why" in where ? <div>{where.why}</div> : null}
      {run !== undefined ? (
        <button type="button" className="link" onClick={() => onRun(run)}>
          See the run
        </button>
      ) : null}
      <div className="muted small">
        {active === undefined
          ? "The deployed version is not known"
          : active === null
            ? "No version is deployed"
            : active === v.version
              ? null
              : `Deployed: ${active}`}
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

/**
 * Whether a version's row has a cell for each channel. A product that does not read what is
 * published has a channel only where something was really deployed to it.
 */
const byChannel = (v: VersionProgress) =>
  v.use.reads !== false || v.channels.some((c) => c.last !== null);

/** Where a version is, in one cell, for a product that has no deploy of it. */
function Published(props: { version: VersionProgress }) {
  const { version: v } = props;
  const where = v.channels.find((c) => c.channel === "production")?.where;
  return (
    <td colSpan={CHANNELS.length} data-testid={`where-${v.id}`}>
      {v.merged || !where ? (
        <strong>Published, not used yet</strong>
      ) : (
        <>
          <strong>{WHERE[where.at]}</strong>
          {"why" in where ? <div>{where.why}</div> : null}
        </>
      )}
    </td>
  );
}

/** Which version each product uses, in staging and in production. */
export function ProgressView(props: { looked: Looked; host: PublishHost }) {
  const { progress, error, at } = props.looked;
  const [open, notOpened] = useBrowser(props.host);
  return (
    <div className="publish-progress">
      {error ? (
        <div className="error-note" role="alert">
          Where it is could not be asked of GitHub.
          {progress ? ` What follows is from ${at?.toLocaleTimeString()}.` : null}
          <Details>{error}</Details>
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
              {progress.versions.some(byChannel) ? (
                CHANNELS.map((c) => <th key={c}>{c === "staging" ? "Staging" : "Production"}</th>)
              ) : (
                <th colSpan={CHANNELS.length}>Where it is</th>
              )}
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
                {!byChannel(v) ? (
                  <Published version={v} />
                ) : (
                  v.channels.map((s) =>
                    v.use.reads === false && s.last === null ? (
                      <td key={s.channel} data-testid={`where-${v.id}-${s.channel}`}>
                        No deploy here
                      </td>
                    ) : (
                      <ChannelCell
                        key={s.channel}
                        version={v}
                        status={s}
                        onRun={(run) => open("run", run)}
                      />
                    ),
                  )
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {notOpened}
    </div>
  );
}
