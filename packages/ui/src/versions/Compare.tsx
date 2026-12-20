import {
  bumpCovers,
  bumpTaken,
  diffVersions,
  earlierOf,
  type VersionDiff,
} from "@flow-editor/core";
import { useMemo, useState } from "react";
import { Changes } from "./Changes.tsx";
import { DiffGraph } from "./DiffGraph.tsx";
import type { AnyAdapter } from "./read.ts";
import { at, beforeOf, keyNow, keyOf, nameOf, type Subject, type Version } from "./scope.ts";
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
  const { rows } = subject;
  const open = rows.find((r) => keyOf(r) === subject.open) ?? rows[0];
  if (!open || rows.length < 2) return null;
  const before = beforeOf(subject, open);
  if (before) return { before: keyOf(before), after: keyOf(open) };
  const other = rows.find((r) => r !== open)!;
  return { before: keyOf(open), after: keyOf(other) };
}

/** The pair that was chosen, as long as both are there; saving gives the open text another key. */
function pairNow(subject: Subject, chosen: Pair | null): Pair | null {
  const before = chosen && keyNow(subject, chosen.before);
  const after = chosen && keyNow(subject, chosen.after);
  return before && after ? { before, after } : defaultPair(subject);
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

const unread = (subject: Subject, v: Version) =>
  v.row.unsaved
    ? "The open text does not parse"
    : `${nameOf(subject, v.row)} cannot be read (${v.why})`;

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
  const pair = useMemo(() => pairNow(subject, props.pair), [subject, props.pair]);
  const shown = useMemo(() => {
    const before = pair && at(subject, pair.before);
    const after = pair && at(subject, pair.after);
    if (!before || !after) return null;
    const { doc: a, text: was } = before;
    const { doc: b, text: now } = after;
    if (a === null || b === null || was === null || now === null) {
      return { before, after, diff: null };
    }
    const diff = diffVersions(versions, a, b, {
      catalog,
      texts: [was, now],
      earlier: earlierOf(rows, before.row),
      ...(part ? { part } : {}),
    });
    return { before, after, diff };
  }, [subject, versions, catalog, part, rows, pair]);
  if (!pair || !shown) {
    return (
      <div className="v-empty" data-testid="compare">
        There is only one version, so there is nothing to compare it with.
      </div>
    );
  }
  const { before, after, diff } = shown;
  const [was, now] = [before.text, after.text];
  const pick = (label: string, side: keyof Pair) => (
    <label>
      {label}
      <select
        className="mono"
        value={pair[side]}
        onChange={(e) => props.onPair({ ...pair, [side]: e.target.value })}
        data-testid={`compare-${side}`}
      >
        {rows.map((r) => (
          <option key={keyOf(r)} value={keyOf(r)}>
            {nameOf(subject, r)}
          </option>
        ))}
      </select>
    </label>
  );
  const graph = diff?.graph ?? null;
  const modes: Mode[] = graph ? ["graph", "side", "inline"] : ["side", "inline"];
  const mode = modes.includes(chosen) ? chosen : "side";
  const bad = [before, after].filter((v) => v.doc === null).map((v) => unread(subject, v));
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
              before={before.doc}
              after={after.doc}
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
