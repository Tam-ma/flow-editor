import {
  type Caller,
  callersOf,
  type KnownFlow,
  leftBehind,
  newestFile,
  updateRanges,
  type VersionFile,
  widen,
  withRanges,
} from "@flow-editor/core";
import { useMemo, useState } from "react";
import { failure, type Listing } from "../host.ts";
import { sourceOf } from "../sources.ts";
import { type AnyAdapter, type Reader, readVersions, useKnownFlows } from "./read.ts";
import { keyOf, type Subject } from "./scope.ts";
import type { VersionsProps } from "./VersionsView.tsx";
import { plural, publishedWords } from "./words.ts";

/** The calls that one file makes, or one text that is open. */
interface Group {
  key: string;
  first: Caller;
  calls: Caller[];
}

function groupsOf(callers: readonly Caller[]): Group[] {
  const out: Group[] = [];
  for (const c of callers) {
    const there = out.find(
      ({ first }) =>
        first.source === c.source &&
        first.id === c.id &&
        first.version === c.version &&
        first.unsaved === c.unsaved,
    );
    if (there) there.calls.push(c);
    else {
      const name = `${c.source}-${c.id}`;
      // A flow has another one when a text of it is open.
      const key = out.some((g) => g.key === name) ? `${name}-${c.version}` : name;
      out.push({ key, first: c, calls: [c] });
    }
  }
  return out;
}

/** Every flow that calls: a pack's playbooks count one by one. */
const flowsIn = (callers: readonly Caller[]) =>
  new Set(callers.map((c) => `${c.source} ${c.id} ${c.part ?? ""}`)).size;

export interface CallersProps
  extends Pick<VersionsProps, "folder" | "drafts" | "sinceNow" | "onNew" | "onNote"> {
  reader: Reader;
  adapter: AnyAdapter;
  listing: Listing;
  subject: Subject;
  flowId: string;
  /** The open file, with the version that its text has now. */
  open: { path: string; version: string; now: string; dirty: boolean; editable: boolean };
  onEdit: (edit: (doc: unknown) => unknown) => void;
}

/** Who calls the flow, and whom a version leaves behind. */
export function Callers(props: CallersProps) {
  const { reader, adapter, listing, subject, flowId, folder, open, drafts } = props;
  const { versions, catalog, part, rows } = subject;
  const { source } = adapter;
  const known = useKnownFlows(reader, listing, drafts);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const flows = useMemo(() => {
    const all = known?.flows ?? [];
    // Playbooks call each other inside the pack, so what counts is the pack as it is now.
    if (part === undefined || !open.dirty) return all;
    return all.map((f): KnownFlow => {
      const own = f.source === source && f.id === flowId;
      const files = f.files.filter((x) => x.unsaved && x.version === open.now);
      return own && files.length ? { ...f, files } : f;
    });
  }, [known, part, open.dirty, open.now, source, flowId]);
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
  const blocked = ({ first }: Group): string | null => {
    if (!exists) return `${version} is not made yet.`;
    if (first.source !== source) {
      return `${sourceOf(first.source).displayName} flows are not changed from here: open that source.`;
    }
    if (first.within) {
      if (first.version !== open.now) return `Open ${first.version} to change it.`;
      return open.editable ? null : "Make a new version of it first.";
    }
    if (first.unsaved) return "It is open and not saved: change the range there.";
    return drafts.some((d) => d.source === source && d.id === first.id)
      ? `${first.id} has changes that are not saved: save them first.`
      : null;
  };
  const left = groupsOf(callers).filter((g) => g.calls.some((c) => behind.has(c)));
  const ready = left.filter((g) => !g.first.within && blocked(g) === null);

  const update = async (groups: readonly Group[]) => {
    const since = props.sinceNow();
    const stay = groups.length > 1;
    setBusy(true);
    setError(null);
    const done: string[] = [];
    try {
      for (const { first, calls } of groups) {
        const { id } = first;
        const entry = listing.flows.find((e) => e.id === id);
        const flow = flows.find((f) => f.source === source && f.id === id);
        if (!entry || !flow) throw new Error(`${id} is no longer in the checkout`);
        const files = await readVersions(reader, adapter, entry, listing.published);
        // What was read may be of another checkout by now.
        if (since() === "checkout") {
          throw new Error(`the checkout was changed before ${id} could be`);
        }
        const behindNow = calls.filter((c) => behind.has(c));
        // By the checkout's own rules, not the editor's copy that the list of flows was read by.
        const known = { ...flow, files, versions };
        const next = updateRanges<unknown>(known, behindNow, version, { catalog });
        const text = adapter.serialize(next.doc);
        const why = await props.onNew(text, `${stay ? id : "New version"}:`, { stay, since });
        if (why) throw new Error(why);
        done.push(`${id} ${next.version}`);
      }
      if (stay) {
        props.onNote(
          "ok",
          `Opened ${done.join(" and ")}, not saved yet: open each to look and save`,
        );
      }
    } catch (e) {
      const so = done.length ? `${done.join(" and ")} opened, and then: ` : "";
      // Nobody looks at this page any more.
      if (since()) props.onNote("error", `Not updated: ${so}${failure(e)}`);
      else setError(`${so}${failure(e)}`);
    } finally {
      setBusy(false);
    }
  };

  /** Changes the ranges inside the open file, with the versions and notes that go with it. */
  const change = (calls: readonly Caller[]) => {
    const others = drafts.filter((d) => d.source === source && d.id === flowId);
    const files: VersionFile[] = [
      // Its own file is written over, unless the text is a later version than that.
      ...subject.files.filter(
        (f) => !f.unsaved && (f.path !== open.path || open.now !== open.version),
      ),
      ...others
        .filter((d) => d.path !== open.path)
        .map((d) => ({ version: d.version, published: false, doc: d.doc, unsaved: true })),
    ];
    props.onEdit((doc) => {
      const next = withRanges(versions, doc, flowId, calls, version);
      const note = `Calls ${part} ${version}`;
      return versions.amend ? versions.amend(next, { files, catalog, note }).doc : next;
    });
  };

  const count = flowsIn(callers);
  const lost = flowsIn([...behind]);
  const { unread } = known;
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
              : `${version} reaches ${count === 1 ? "its one caller" : `all ${count} callers`}${unread.length ? " that could be read" : ""}.`}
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
          {unread.length
            ? `No call of ${part ?? flowId} was found, but not everything could be read.`
            : `No flow here calls ${part ?? flowId}. The newest version of every source's flows was read, in the checkout and on its origin/main, and every text that is open.`}
        </p>
      )}
      {error ? (
        <div className="error-note" role="alert">
          Not updated: {error}
        </div>
      ) : null}
      <ul className="v-caller-list">
        {groupsOf(callers).map((g) => {
          const { first } = g;
          const mine = g.calls.filter((c) => behind.has(c));
          const why = mine.length ? blocked(g) : null;
          const ranges = [...new Set(mine.map((c) => widen(c.range, version)))].join(", ");
          return (
            <li key={g.key} className="v-caller" data-testid={`caller-${g.key}`}>
              <div className="v-row-head">
                <strong className="mono">{first.id}</strong>
                <span className="mono">{first.version}</span>
                <span className="v-tag">{sourceOf(first.source).displayName}</span>
                {first.unsaved ? (
                  <span className="v-tag warn">not saved</span>
                ) : first.within ? null : (
                  <span className={first.published ? "v-tag ok" : "v-tag"}>
                    {publishedWords(first.published)}
                  </span>
                )}
                {first.away ? <span className="v-tag warn">not in this checkout</span> : null}
                <span className="spacer" />
                {mine.length && !why ? (
                  first.within ? (
                    <button type="button" onClick={() => change(mine)}>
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
      {unread.length ? (
        <p className="v-why warn">
          Not read, so a call in them would not show here: {unread.join("; ")}.
        </p>
      ) : null}
    </div>
  );
}
