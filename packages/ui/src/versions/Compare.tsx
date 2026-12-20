import { bumpCovers, bumpTaken, diffVersions, type VersionDiff } from "@flow-editor/core";
import { useMemo, useState } from "react";
import { Changes } from "./Changes.tsx";
import { DiffGraph } from "./DiffGraph.tsx";
import type { AnyAdapter } from "./read.ts";
import { at, keyOf, nameOf, OPEN, type Subject, type Version } from "./scope.ts";
import { TextDiff } from "./TextDiff.tsx";
import { plural } from "./words.ts";

const MODES = { graph: "Graph", side: "Side by side", inline: "Inline" };
type Mode = keyof typeof MODES;

export interface Pair {
  before: string;
  after: string;
}

/** What is open against the version before it; the oldest against the newest. */
export function defaultPair(subject: Subject): Pair | null {
  const there = subject.rows.filter((r) => r.state !== "missing");
  const open = there.find((r) => keyOf(r) === subject.open) ?? there[0];
  if (!open || there.length < 2) return null;
  const before = there.find((r) => !r.unsaved && r.version === open.before);
  if (before) return { before: keyOf(before), after: keyOf(open) };
  const other = there.find((r) => r !== open)!;
  return { before: keyOf(open), after: keyOf(other) };
}

/** The outcome of a comparison in a sentence. */
function verdict(subject: Subject, a: Version, b: Version, diff: VersionDiff): string {
  const { changes, bump } = diff;
  if (diff.same) return "The two are the same.";
  if (diff.formatting) return "Nothing in the flow changed: only its formatting did.";
  if (!changes.length) return "Only the version or its note changed: nothing that runs did.";
  const breaking = changes.filter((c) => c.breaks).length;
  const what = `${plural(changes.length, "change")}${breaking ? `, ${breaking} of them breaking callers` : ""}.`;
  if (bump === "none") return what;
  const { versions } = subject;
  const [was, now] = [a.row.version, b.row.version];
  const later =
    versions.reads(was) && versions.reads(now) && versions.compare(was, now) < 0
      ? bumpTaken(was, now)
      : null;
  const short =
    later && !bumpCovers(later, bump) ? ` From ${was} to ${now} is only a ${later} one.` : "";
  return `${what} They need a ${bump} version.${short}`.replace(
    "1 change. They need",
    "1 change. It needs",
  );
}

const unread = (v: Version) =>
  v.key === OPEN ? "The open text does not parse" : `${v.row.version} cannot be read (${v.why})`;

/** Any two versions, or the open text and a version: what changed, and the two texts. */
export function Compare(props: {
  subject: Subject;
  adapter: AnyAdapter;
  pair: Pair | null;
  onPair: (pair: Pair) => void;
}) {
  const { subject } = props;
  const { versions, catalog, part, rows } = subject;
  const [chosen, setMode] = useState<Mode>("graph");
  const [step, setStep] = useState<string | null>(null);
  const pair = props.pair ?? defaultPair(subject);
  const before = pair && at(subject, pair.before);
  const after = pair && at(subject, pair.after);
  // `at` makes a new object each time: what is compared is in these.
  const [a, b] = [before?.doc ?? null, after?.doc ?? null];
  const [was, now] = [before?.text ?? null, after?.text ?? null];
  const diff = useMemo(
    () =>
      a === null || b === null || was === null || now === null
        ? null
        : diffVersions(versions, a, b, { catalog, texts: [was, now], ...(part ? { part } : {}) }),
    [versions, catalog, part, a, b, was, now],
  );
  if (!pair || !before || !after) {
    return (
      <div className="v-empty" data-testid="compare">
        There is only one version, so there is nothing to compare it with.
      </div>
    );
  }
  const pick = (label: string, side: keyof Pair) => (
    <label>
      {label}
      <select
        className="mono"
        value={pair[side]}
        onChange={(e) => props.onPair({ ...pair, [side]: e.target.value })}
        data-testid={`compare-${side}`}
      >
        {rows
          .filter((r) => r.state !== "missing")
          .map((r) => (
            <option key={keyOf(r)} value={keyOf(r)}>
              {nameOf(r)}
            </option>
          ))}
      </select>
    </label>
  );
  const graph = diff?.graph ?? null;
  const modes: Mode[] = graph ? ["graph", "side", "inline"] : ["side", "inline"];
  const mode = modes.includes(chosen) ? chosen : "side";
  const bad = [before, after].filter((v) => v.doc === null).map(unread);
  return (
    <div className="v-compare" data-testid="compare">
      <div className="v-bar">
        {pick("From", "before")}
        {pick("to", "after")}
        <button
          type="button"
          onClick={() => props.onPair({ before: pair.after, after: pair.before })}
          title="Compare the other way round"
        >
          Swap
        </button>
        <span className="spacer" />
        <div className="tabs" role="tablist" aria-label="Show the difference">
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className={mode === m ? "tab active" : "tab"}
              onClick={() => setMode(m)}
              data-testid={`compare-${m}`}
            >
              {MODES[m]}
            </button>
          ))}
        </div>
      </div>
      <div className="v-split">
        <div className="v-left">
          <p
            className={diff?.changes.some((c) => c.breaks) ? "v-verdict breaks" : "v-verdict"}
            data-testid="verdict"
          >
            {diff
              ? verdict(subject, before, after, diff)
              : `${bad.join(", and ")}: what changed cannot be told.`}
          </p>
          {diff ? (
            <Changes
              changes={diff.changes}
              stamps={diff.stamps}
              {...(mode === "graph" ? { selected: step, onPick: setStep } : {})}
            />
          ) : null}
        </div>
        <div className="v-right">
          {mode === "graph" && graph ? (
            <DiffGraph
              key={`${pair.before} ${pair.after}`}
              diff={graph}
              adapter={props.adapter}
              catalog={catalog}
              before={a}
              after={b}
              selected={step}
              onSelect={setStep}
            />
          ) : was !== null && now !== null && mode !== "graph" ? (
            <TextDiff key={`${pair.before} ${pair.after}`} before={was} after={now} mode={mode} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
