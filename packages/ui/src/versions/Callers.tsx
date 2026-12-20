import {
  type Caller,
  callersOf,
  type KnownFlow,
  leftBehind,
  newestFile,
  type SourceId,
  type Stamped,
  updateRanges,
  widen,
} from "@flow-editor/core";
import { useMemo, useState } from "react";
import { failure, type Host, type Listing } from "../host.ts";
import { sourceOf } from "../sources.ts";
import { type AnyAdapter, readVersions, useKnownFlows } from "./read.ts";
import { keyOf, type Subject } from "./scope.ts";
import { plural, publishedWords } from "./words.ts";

/** The calls that one file makes. */
interface Group {
  key: string;
  source: SourceId;
  id: string;
  calls: Caller[];
}

function groupsOf(callers: readonly Caller[]): Group[] {
  const out = new Map<string, Group>();
  for (const c of callers) {
    const key = `${c.source}-${c.id}`;
    const there = out.get(key);
    if (there) there.calls.push(c);
    else out.set(key, { key, source: c.source, id: c.id, calls: [c] });
  }
  return [...out.values()];
}

/** Every flow that calls: a pack's playbooks count one by one. */
const flowsIn = (callers: readonly Caller[]) =>
  new Set(callers.map((c) => `${c.source} ${c.id} ${c.part ?? ""}`)).size;

export interface CallersProps {
  host: Host;
  adapter: AnyAdapter;
  listing: Listing;
  subject: Subject;
  flowId: string;
  folder: string | null;
  /** The file's version, and its content now when it can be changed. */
  open: { version: string; doc: unknown; editable: boolean };
  /** The flows of this source with changes that are not saved. */
  unsaved: ReadonlySet<string>;
  /** Opens new versions of callers, not saved; `stay` leaves this flow in view. */
  onMake: (flow: string, made: Stamped<unknown>, stay: boolean) => Promise<string | null>;
  onEdit: (edit: (doc: unknown) => unknown) => void;
  onDone: (text: string) => void;
}

/** Who calls the flow, and whom a version leaves behind. */
export function Callers(props: CallersProps) {
  const { host, adapter, listing, subject, flowId, folder, open, unsaved } = props;
  const { versions, catalog, part, rows } = subject;
  const { source } = adapter;
  const known = useKnownFlows(host, listing);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const flows = useMemo(() => {
    const all = known?.flows ?? [];
    // Playbooks call each other inside the pack, so what counts is the pack as it is now.
    if (part === undefined || open.doc === null) return all;
    const now = { version: open.version, published: false, doc: open.doc };
    return all.map(
      (f): KnownFlow =>
        f.source === source && f.id === flowId
          ? { ...f, files: [now, ...f.files.filter((x) => x.version !== now.version)] }
          : f,
    );
  }, [known, part, open.doc, open.version, source, flowId]);
  const callers = useMemo(
    () => callersOf({ source, folder, id: flowId, ...(part ? { part } : {}) }, flows),
    [source, folder, flowId, part, flows],
  );

  const made = [...new Set(rows.filter((r) => versions.reads(r.version)).map((r) => r.version))];
  const newest = newestFile(
    versions,
    made.map((version) => ({ version, published: null, doc: null })),
  )?.version;
  const major = newest === undefined ? null : versions.nextVersion(newest, "major", made);
  const behindOf = (v: string) => callers.filter((c) => leftBehind(c, v));
  // The version that is on its way, or else the next one that could break them.
  const coming = rows.some((r) => r.version === newest && r.published === false);
  const usual =
    newest !== undefined && (coming || behindOf(newest).length) ? newest : (major ?? newest);
  const version = chosen ?? usual ?? "";
  const behind = new Set(behindOf(version));
  const exists = made.includes(version);

  if (!known) {
    return (
      <div className="v-empty" data-testid="callers" role="status">
        Reading the flows of every source…
      </div>
    );
  }

  /** Why a caller cannot be changed from here; null when it can. */
  const blocked = (g: Group): string | null => {
    if (!exists) return `${version} is not made yet.`;
    if (g.source !== source) {
      return `${sourceOf(g.source).displayName} flows cannot be changed in this window${sourceOf(g.source).available ? ": open that source" : " yet"}.`;
    }
    if (g.calls[0]?.within) {
      if (g.calls[0].version !== open.version) return `Open ${g.calls[0].version} to change it.`;
      return open.editable ? null : "Make a new version of it first.";
    }
    return unsaved.has(g.id) ? `${g.id} has changes that are not saved: save them first.` : null;
  };
  const left = groupsOf(callers).filter((g) => g.calls.some((c) => behind.has(c)));
  const ready = left.filter((g) => !g.calls[0]?.within && blocked(g) === null);

  const update = async (groups: readonly Group[]) => {
    setBusy(true);
    setError(null);
    const done: string[] = [];
    try {
      for (const g of groups) {
        const calls = g.calls.filter((c) => behind.has(c));
        const entry = listing.flows.find((e) => e.id === g.id);
        const flow = flows.find((f) => f.source === g.source && f.id === g.id);
        if (!entry || !flow) throw new Error(`${g.id} is no longer in the checkout`);
        const files = await readVersions(host, adapter, entry);
        const next = updateRanges<unknown>({ ...flow, files }, calls, version, { catalog });
        const why = await props.onMake(g.id, next, groups.length > 1);
        if (why) throw new Error(why);
        done.push(`${g.id} ${next.version}`);
      }
      if (groups.length > 1) {
        props.onDone(`Opened ${done.join(" and ")}, not saved yet: open each to look and save`);
      }
    } catch (e) {
      const so = done.length ? `${done.join(" and ")} opened, and then: ` : "";
      setError(`${so}${failure(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const count = flowsIn(callers);
  const lost = flowsIn([...behind]);
  return (
    <div className="v-callers" data-testid="callers">
      {callers.length ? (
        <div className="v-bar">
          <label>
            With
            <select
              className="mono"
              value={version}
              onChange={(e) => setChosen(e.target.value)}
              data-testid="callers-version"
            >
              {major && !made.includes(major) ? (
                <option value={major}>{major} · the next major version</option>
              ) : null}
              {rows
                .filter((r) => versions.reads(r.version))
                .map((r) => (
                  <option key={keyOf(r)} value={r.version}>
                    {r.version}
                    {r.unsaved ? " · not saved" : r.published === false ? " · not published" : ""}
                  </option>
                ))}
            </select>
          </label>
          <span className={lost ? "v-behind-sum some" : "v-behind-sum"}>
            {lost
              ? `${version} leaves ${lost} of ${plural(count, "caller")} behind.`
              : `${version} reaches ${count === 1 ? "its one caller" : `all ${count} callers`}.`}
            {exists || !lost ? "" : ` ${version} is not made yet: make it first, then update them.`}
          </span>
          <span className="spacer" />
          {ready.length > 1 ? (
            <button type="button" disabled={busy} onClick={() => void update(ready)}>
              Update {ready.length === 2 ? "both" : `all ${ready.length}`}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="v-lead">
          No flow here calls {part ?? flowId}. Flows of every source in the flows checkout were
          read.
        </p>
      )}
      {error ? (
        <div className="error-note" role="alert">
          Not updated: {error}
        </div>
      ) : null}
      <ul className="v-caller-list">
        {groupsOf(callers).map((g) => {
          const [first] = g.calls;
          const mine = g.calls.filter((c) => behind.has(c));
          const why = mine.length ? blocked(g) : null;
          const ranges = [...new Set(mine.map((c) => widen(c.range, version)))].join(", ");
          return (
            <li key={g.key} className="v-caller" data-testid={`caller-${g.key}`}>
              <div className="v-row-head">
                <strong className="mono">{g.id}</strong>
                <span className="mono">{first?.version}</span>
                <span className="v-tag">{sourceOf(g.source).displayName}</span>
                {first?.within ? null : (
                  <span className={first?.published ? "v-tag ok" : "v-tag"}>
                    {publishedWords(first?.published ?? null)}
                  </span>
                )}
                <span className="spacer" />
                {mine.length && !why ? (
                  first?.within ? (
                    <button
                      type="button"
                      onClick={() =>
                        props.onEdit((doc) =>
                          mine.reduce(
                            (d, c) => versions.withRange(d, c, widen(c.range, version)),
                            doc,
                          ),
                        )
                      }
                    >
                      Change to {ranges}
                    </button>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => void update([g])}>
                      New version with {ranges}
                    </button>
                  )
                ) : null}
              </div>
              <ul className="v-calls">
                {g.calls.map((c) => (
                  <li key={`${c.part ?? ""}/${c.step ?? ""}/${c.place?.join(".") ?? ""}`}>
                    <span>
                      {c.part ? <span className="mono">{c.part}, </span> : null}
                      {c.step ? (
                        <>
                          step <span className="mono">{c.step}</span>
                        </>
                      ) : (
                        "in requires.flows"
                      )}
                    </span>
                    <span className="mono">{c.range ?? "any version"}</span>
                    <span>{c.gets === null ? "gets none" : `gets ${c.gets}`}</span>
                    {behind.has(c) ? (
                      <strong className="v-behind">Left behind</strong>
                    ) : (
                      <span className="v-reached">takes {version}</span>
                    )}
                  </li>
                ))}
              </ul>
              {why && exists ? <p className="v-why">{why}</p> : null}
            </li>
          );
        })}
      </ul>
      {known.unread.length ? (
        <p className="v-why warn">
          Not read, so a call in them would not show here: {known.unread.join("; ")}.
        </p>
      ) : null}
    </div>
  );
}
