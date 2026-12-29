/** What to publish, the words for it, and who reviews it. */
import { useEffect, useRef, useState } from "react";
import { failure, type Host } from "../host.ts";
import { type Choice, readChoices, requestOf, UNSAVED, useChoices } from "./candidates.ts";
import type { PublishInfo, PublishNote, ReviewAgent } from "./host.ts";
import { LeftBehind, type WithCallers } from "./LeftBehind.tsx";
import { Published } from "./Published.tsx";
import { Details, Others, useBrowser } from "./parts.tsx";
import type { PublishedVersion } from "./progress.ts";
import { summaryOf } from "./rules.ts";
import { isIn, type PublishSession, useProgress } from "./session.ts";

const keyOf = (c: Choice) => c.file;

/** The changelog of the flow that is open, as the editor has it now. */
export interface Changelog {
  value: string;
  /** Whose field it is: the flow's own (null), or the playbook's with this id. */
  part: string | null;
  /** Changes it in the flow, as an edit of its own field would. Nothing is saved by it. */
  set(text: string): void;
}

/** The flow that is open, which is saved before it is checked, so that the check sees it. */
/** A version as it was saved. */
export interface Saved {
  id: string;
  version: string;
  file: string;
}

export interface OpenFlow {
  /** It has changes that are not saved. */
  unsaved: boolean;
  /**
   * Saves it as Save does: the version it was saved as, which the save may have raised, or null
   * when something is left unsaved.
   */
  save(): Promise<Saved | null>;
  /** Whether a text is the one it was last saved as, with nothing changed since. */
  isSaved(text: string): boolean;
}

/** What the person wrote and chose for a publish. The dialog has it while a note is in the way. */
export interface Typed {
  /** The words as they were changed here: those of the open flow, and of each other by its file. */
  notes: Readonly<Record<string, string>>;
  line: string | null;
  also: ReadonlySet<string>;
  /** The agent that was picked here. */
  picked: string | null;
  /** The note is the flow's changelog, once that is decided. */
  bound: boolean | null;
}

export const UNTYPED: Typed = {
  notes: {},
  line: null,
  also: new Set(),
  picked: null,
  bound: null,
};

/** What to publish, and the words for it. */
export function Draft(props: {
  host: Host;
  session: PublishSession;
  from: WithCallers;
  open: PublishedVersion;
  agents: readonly ReviewAgent[] | null;
  /** The notes of publishes that were started here and did not end well. */
  notes: readonly PublishNote[];
  typed: Typed;
  onTyped: (change: (was: Typed) => Typed) => void;
  changelog?: Changelog;
  own?: OpenFlow;
  /** A check is being started here, or is not any more. */
  onBusy?: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { host, session, from, open, changelog, own } = props;
  const { notes, line, also, picked, bound: kept } = props.typed;
  const type = (change: Partial<Typed>) => props.onTyped((was) => ({ ...was, ...change }));
  const [show, notShown] = useBrowser(host.publisher);
  const read = useChoices(from, open.id, open.version);
  /** As they were read again when the check was asked for. */
  /** As they were read again when the check was asked for: for that list and that flow only. */
  const [fresh, setFresh] = useState<{ of: unknown; target: string; all: Choice[] } | null>(null);
  const target = `${open.id} ${open.version}`;
  const choices = fresh?.of === from.listing && fresh.target === target ? fresh.all : read;
  /** The check asked for last: closing the dialog, or asking again, leaves an earlier one. */
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );
  // The note is the flow's changelog when the note was read from just that field of just that
  // flow or playbook; it is decided once, so that it does not come and go while both are written.
  const first = choices?.[0];
  // Decided as the box is first shown, so that nothing typed into it goes elsewhere.
  const bound =
    kept ??
    (!!first &&
      !!changelog &&
      first.file === open.file &&
      first.noteFrom !== undefined &&
      first.noteFrom === changelog.part);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is decided once
  useEffect(() => {
    if (kept === null && first) type({ bound });
  }, [kept, first, bound]);
  const [saving, setSaving] = useState(false);
  /**
   * Why the check did not start: the flow could not be saved, changed meanwhile, or could not be
   * read again; with what the host said, when it said something.
   */
  const [unsaved, setUnsavedAs] = useState<{ text: string; why?: string } | null>(null);
  const setUnsaved = (text: string | null, why?: string) =>
    setUnsavedAs(text === null ? null : { text, ...(why ? { why } : {}) });
  const there = useProgress(host.publisher, [open], false);
  const [info, setInfo] = useState<PublishInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    host.publisher.info().then(
      (i) => live && setInfo(i),
      (e) => live && setError(failure(e)),
    );
    return () => {
      live = false;
    };
  }, [host]);
  const before = props.agents?.find((a) => a.chosen);
  const agent =
    props.agents?.find((a) => a.id === picked) ??
    (before?.why === null ? before : props.agents?.find((a) => a.why === null));
  const [look, setLook] = useState(false);
  /** The pull request it has already. One that was closed may be followed by another. */
  const found = there.progress?.pull;
  const pull = found && found.state !== "closed" ? found : null;
  if (pull && look) return <Published host={host} versions={[open]} onClose={props.onClose} />;
  const [main, ...others] = choices ?? [];
  const isBound = (c: Choice) => !!bound && !!changelog && c.file === main?.file;
  // The open flow is saved when the check starts: until then it is not held against it.
  const problemsOf = (c: Choice) =>
    own && c.file === open.file ? c.problems.filter((p) => p !== UNSAVED) : c.problems;
  const holdOf = (folder: string) => info?.holds.find((h) => h.folder === folder)?.why;
  const held = holdOf(open.folder);
  /** Why another draft cannot go along. */
  const whyNot = (c: Choice) => {
    const why = holdOf(c.folder);
    if (why) return `On hold. ${why}`;
    const note = props.notes.find((n) => isIn(n, c));
    if (note?.busy === "in-use") return "The notes are in use right now. Try again.";
    return note
      ? "A publish with it was started before. Look at its note first, and forget that."
      : undefined;
  };
  /** The save may give the open flow another file: its words are still its own. */
  const wordsOf = (c: Choice) => (c === main ? "" : keyOf(c));
  const noteOf = (c: Choice) =>
    isBound(c) && changelog ? changelog.value : (notes[wordsOf(c)] ?? c.note);
  const chosen = main ? [main, ...others.filter((c) => also.has(keyOf(c)) && !whyNot(c))] : [];
  const summary = line ?? summaryOf(main ? noteOf(main) : "");
  const ready =
    !!info &&
    // Who gets the files is seen first.
    !!props.agents &&
    !held &&
    !pull &&
    !saving &&
    !props.notes.some((n) => n.broken) &&
    chosen.length > 0 &&
    summary.trim() !== "" &&
    chosen.every((c) => problemsOf(c).length === 0 && noteOf(c).trim() !== "");
  /**
   * Pull requests with what goes along, or that nobody can tell of. One with the main flow keeps it
   * from starting.
   */
  const same = (there.progress?.others ?? [])
    .filter((p) => p.number !== pull?.number)
    .map((p) => ({ ...p, sure: chosen.some((c) => p.files.includes(c.file)) }))
    .filter((p) => p.sure || !p.whole);
  /**
   * Saves the open flow first, when it has changes, and reads all again: what is checked is what
   * is saved, and nothing else.
   */
  const start = async () => {
    props.onBusy?.(true);
    // From the yes until the session has the request: a restart waits.
    const prepared = session.prepare();
    try {
      await check();
    } finally {
      prepared();
      props.onBusy?.(false);
    }
  };
  const check = async () => {
    const my = ++attempt.current;
    const live = () => attempt.current === my;
    setSaving(true);
    setUnsaved(null);
    let now: Choice[];
    try {
      let at: Saved = { id: open.id, version: open.version, file: open.file };
      if (own?.unsaved) {
        const saved = await own.save();
        if (!live()) return;
        if (!saved) {
          setUnsaved("It was not saved, so nothing was checked. Save it, and check it again.");
          return;
        }
        at = saved;
      }
      // Read again as the checkout is now: the save may have made another version.
      let all: Choice[];
      try {
        const listing = await host.listFlows(from.source.id);
        if (!live()) return;
        all = await readChoices({ ...from, listing }, at.id, at.version);
      } catch (e) {
        if (live()) {
          setUnsaved(
            "The flows could not be read again, so nothing was checked. Check it again.",
            failure(e),
          );
        }
        return;
      }
      if (!live()) return;
      setFresh({ of: from.listing, target, all });
      const byFile = new Map(all.map((c) => [c.file, c]));
      const mine = byFile.get(at.file);
      const rest = chosen.slice(1).map((c) => byFile.get(c.file));
      const bad = (c: Choice | undefined) => !c || c.problems.length > 0;
      if (!mine || bad(mine) || rest.some(bad) || (own && !own.isSaved(mine.text))) {
        setUnsaved("It changed while it was saved, so nothing was checked. Check it again.");
        return;
      }
      now = [mine, ...(rest as Choice[])];
    } finally {
      if (live()) setSaving(false);
    }
    // What was written for the open flow is for the version it was saved as.
    const sent = now.map((c, i) => ({ ...c, note: noteOf(i === 0 && main ? main : c).trim() }));
    const request = requestOf(host, from.source, summary.trim(), sent).then((r) =>
      // The one that is shown, also when it is the one remembered: another window may change that.
      agent ? { ...r, agent: agent.id } : r,
    );
    const versions = sent.map(({ folder, id, version, file, title, note, changes, text }) => ({
      ...{ folder, id, version, file, note, changes, text },
      ...(title ? { title } : {}),
    }));
    if (!live()) return;
    void session.start(from.listing.place.checkout, request, versions, from.source.id);
  };
  const noteField = (c: Choice, label: string) => (
    <label>
      {label}
      <textarea
        rows={3}
        value={noteOf(c)}
        onChange={(e) =>
          isBound(c) && changelog
            ? changelog.set(e.target.value)
            : type({ notes: { ...notes, [wordsOf(c)]: e.target.value } })
        }
        data-testid={`publish-note-${c.id}`}
      />
    </label>
  );
  return (
    <form
      className="publish-part"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void start();
      }}
    >
      {held ? (
        <div className="banner-note warn" role="note" data-testid="held">
          <strong>On hold.</strong> {held}
        </div>
      ) : (
        <p className="muted">
          It is checked and reviewed here first, which may take some minutes. Nothing is sent before
          you have seen the result and said yes. Then the app opens a pull request, and people merge
          it on GitHub.
        </p>
      )}
      {pull ? (
        <div className="banner-note" role="status" data-testid="has-pull">
          {pull.state === "merged"
            ? "This version is published on GitHub already, maybe not just as it is here."
            : "It has a pull request already."}{" "}
          {pull.state === "merged" ? (
            <>
              <button type="button" className="link" onClick={() => setLook(true)}>
                See where it is
              </button>
              <Details>
                The flows checkout on this computer does not have it yet: fetch main there to see
                it.
              </Details>
            </>
          ) : (
            <button type="button" className="link" onClick={() => show("pull", pull.number)}>
              See pull request #{pull.number}
            </button>
          )}
        </div>
      ) : null}
      {error ? (
        <div className="error-note" role="alert">
          What publishing needs could not be read on this computer.
          <Details>{error}</Details>
        </div>
      ) : null}
      {unsaved ? (
        <div className="error-note" role="alert" data-testid="publish-unsaved">
          {unsaved.text}
          {unsaved.why ? <Details>{unsaved.why}</Details> : null}
        </div>
      ) : null}
      {main ? (
        <>
          <Problems of={main} problems={problemsOf(main)} />
          {noteField(main, "What changed, for those who use it")}
          <label>
            The same in one short line
            <input
              value={summary}
              maxLength={200}
              onChange={(e) => type({ line: e.target.value })}
              data-testid="publish-summary"
            />
          </label>
        </>
      ) : (
        <p className="muted">{choices ? "Its file is not there any more." : "Reading…"}</p>
      )}
      {others.length ? (
        <fieldset className="publish-others">
          <legend>Other drafts, to go out together with it</legend>
          {others.map((c) => {
            const why = whyNot(c);
            const on = also.has(keyOf(c)) && !why;
            return (
              <div key={keyOf(c)} className="publish-other">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!!why}
                    onChange={() => {
                      const next = new Set(also);
                      if (!next.delete(keyOf(c))) next.add(keyOf(c));
                      type({ also: next });
                    }}
                    data-testid={`publish-also-${c.id}`}
                  />
                  <span className="mono">
                    {c.folder}/{c.id}@{c.version}
                  </span>
                </label>
                {why ? <div className="muted small">{why}</div> : null}
                {on ? (
                  <>
                    <Problems of={c} problems={problemsOf(c)} />
                    {noteField(c, "What changed in it")}
                  </>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ) : null}
      <LeftBehind
        host={host}
        from={from}
        chosen={chosen}
        onMade={(file) => props.onTyped((was) => ({ ...was, also: new Set(was.also).add(file) }))}
      />
      <AgentPick
        agents={props.agents}
        agent={agent}
        gone={before && before.why !== null ? before : null}
        onPick={(picked) => type({ picked })}
      />
      <Others of={same} onPull={(number) => show("pull", number)} />
      {notShown}
      <div className="dialog-actions">
        <button
          type="button"
          onClick={() => {
            // A check that is still being saved for is not started any more.
            attempt.current++;
            props.onClose();
          }}
        >
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!ready} data-testid="publish-check">
          {own?.unsaved ? (saving ? "Saving…" : "Save and check it") : "Check and review it"}
        </button>
      </div>
    </form>
  );
}

/** The most problems of one version that are listed. */
const MOST = 6;

function Problems(props: { of: Choice; problems: readonly string[] }) {
  const { id } = props.of;
  const { problems } = props;
  if (!problems.length) return null;
  return (
    <div className="error-note" role="alert" data-testid={`publish-problems-${id}`}>
      <strong>{props.of.title ?? id} cannot be published yet</strong>
      <ul>
        {problems.slice(0, MOST).map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      {problems.length > MOST ? `and ${problems.length - MOST} more` : null}
    </div>
  );
}

/** Who reviews it. The choice is remembered. */
function AgentPick(props: {
  agents: readonly ReviewAgent[] | null;
  agent: ReviewAgent | undefined;
  /** The one that was chosen before, and cannot be used now. */
  gone: ReviewAgent | null;
  onPick: (id: string) => void;
}) {
  const { agents, agent, gone } = props;
  if (!agents) return <p className="muted small">Looking for a coding agent to review it…</p>;
  if (!agent) {
    return (
      <div className="banner-note warn" role="note" data-testid="no-agent">
        {agents.length ? (
          <>
            <strong>There is nobody to review it.</strong> A coding agent on this computer does
            that, and none is ready:
          </>
        ) : (
          <strong>Which coding agent could review it can't be found out now.</strong>
        )}
        <ul>
          {agents.map((a) => (
            <li key={a.id}>
              {a.name}: {a.why}
            </li>
          ))}
        </ul>
        You can still have it checked, but nothing is sent without a review.
      </div>
    );
  }
  return (
    <div>
      <label>
        Who reviews it
        <select
          value={agent.id}
          onChange={(e) => props.onPick(e.target.value)}
          data-testid="publish-agent"
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={a.why !== null}>
              {a.why === null ? a.name : `${a.name} (not ready)`}
            </option>
          ))}
        </select>
      </label>
      {gone ? (
        <p className="muted small">
          {gone.name}, which you chose before, is not ready: {gone.why}
        </p>
      ) : (
        <p className="muted small">
          A coding agent on this computer, with your own account. It reads the flow, and can change
          nothing.
        </p>
      )}
    </div>
  );
}
