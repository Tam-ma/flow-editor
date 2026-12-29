/** The notes that publishes left on this computer: a way to GitHub, and to forget them here. */
import { type ReactNode, useState } from "react";
import type { Host } from "../host.ts";
import type { PublishNote, PublishOpened } from "./host.ts";
import { Details, sentence, useBrowser } from "./parts.tsx";
import type { PublishSession } from "./session.ts";

interface Props {
  host: Host;
  session: PublishSession;
  onForgotten: (note: PublishNote) => void;
}

/**
 * The name of its file. What isn't shown whole is only an end in just this spelling: the id has every
 * byte of the name.
 */
const fileOf = ({ id, name }: PublishNote) => (id.endsWith("2e6a736f6e") ? `${name}.json` : name);

/** The way to all pull requests that a branch has had, open and ended. */
export const SeeBranch = (props: {
  branch: string | null;
  open: ReturnType<typeof useBrowser>[0];
}) => (
  <button type="button" className="link" onClick={() => props.open("branch", props.branch)}>
    {props.branch ? "See its pull requests on GitHub" : "See the pull requests on GitHub"}
  </button>
);

/** The way to a pull request that is known by its number. */
export const SeePull = (props: { pull: number; open: ReturnType<typeof useBrowser>[0] }) => (
  <button type="button" className="link" onClick={() => props.open("pull", props.pull)}>
    See pull request #{props.pull}
  </button>
);

/** Forgets a note on this computer only, and says when that was not done. */
function Forget(props: Props & { note: PublishNote; label: string }) {
  const { session, note } = props;
  const [refused, setRefused] = useState<string | null>(null);
  const forget = async () => {
    setRefused(await session.forget(note, () => props.onForgotten(note)));
  };
  return (
    <>
      {note.mark === null && note.broken !== "no-note" ? (
        <button type="button" onClick={() => void session.refresh()}>
          Try again
        </button>
      ) : (
        <button type="button" onClick={() => void forget()}>
          {props.label}
        </button>
      )}
      {refused === null ? null : (
        <div className="error-note" role="alert" data-testid="not-forgotten">
          {note.broken === "no-note" ? "It was not set aside." : "It was not forgotten."}{" "}
          {sentence(refused)}
        </div>
      )}
    </>
  );
}

const UNKNOWN =
  "This editor doesn't know how this publish ended. Look on GitHub whether its pull request was opened.";

const WHAT_AND_WHOSE = "what is in it and whose it is.";

/**
 * Before a branch is removed. The app cannot say what it has now, or even whether it made it: git may
 * not have said so, and anybody who may push can change it.
 */
export const LOOK_FIRST = `Before you remove it on GitHub, look at ${WHAT_AND_WHOSE}`;

/** Why nobody can say yet how it ended. */
const BUSY = {
  "in-use": "The notes are in use right now, so this publish may still be going on.",
  unknown: "Nobody can say whether another editor window is publishing this right now.",
};

/** The same, when it is known that GitHub opened none. */
const NEVER = {
  refused: "This publish was started, and GitHub refused to open its pull request.",
  unasked: "This publish was started, and ended before GitHub was asked to open its pull request.",
};

/** The same, while this window knows it and its own note says nothing of how it ended. */
const NONE = "This publish was started, and no pull request was opened for it.";

/** How a pull request was opened that is to be looked at: with what, and by whom. */
export function openedAs({ contents, stranger }: Pick<PublishOpened, "contents" | "stranger">) {
  const account = "GitHub didn't name the account you said yes to.";
  if (contents === "reviewed") return `opened with what was reviewed, but ${account}`;
  const what =
    contents === "other"
      ? "opened, but not with what was reviewed."
      : "opened, and GitHub didn't say whether with what was reviewed.";
  return stranger ? `${what} ${account}` : what;
}

/** What a note says, as far as it can be read. */
function saysOf({ id, busy, broken, never, pull, contents, stranger }: PublishNote): string {
  if (broken === "unread") return "A note can't be read right now. Try again.";
  if (broken === "no-note")
    return id === ""
      ? "Something in the app's folder is where a folder of notes belongs, and is no folder, or only a link to one."
      : "Something in the app's folder has the name of a note and can't be read as one.";
  if (broken) return "The note of a publish is damaged, so nobody can say which one it was.";
  if (busy) return BUSY[busy];
  if (never) return NEVER[never];
  if (pull === null) return UNKNOWN;
  return `It was ${openedAs({ contents: contents ?? "unknown", stranger })}`;
}

/** The note that was shown is gone, and it was not forgotten here: nobody knows more than that. */
export function Gone(props: { host: Host; branch: string | null }) {
  const [open, notOpened] = useBrowser(props.host.publisher);
  return (
    <>
      <p role="status" data-testid="forgotten">
        The note is gone. Another editor window may have published this version, or forgotten the
        note. Look on GitHub. <SeeBranch branch={props.branch} open={open} />
      </p>
      {notOpened}
    </>
  );
}

/** What was done with a note in this window. */
export const Forgotten = (props: { note: PublishNote }) => (
  <p role="status" data-testid="forgotten">
    {props.note.broken === "no-note"
      ? "It was set aside, and nothing in it was changed."
      : "The note is gone. Forgetting it did not change GitHub."}
  </p>
);

/** The note of one publish. */
export function Note(
  props: Props & {
    note: PublishNote;
    /** It is of this window's own publish, of which it knows that no pull request was opened. */
    none?: boolean;
    /** The same, and it saw that somebody changed the branch. */
    changed?: boolean;
    children?: ReactNode;
  },
) {
  const { note } = props;
  const { busy } = note;
  // What the note says counts more.
  const none = props.none && !note.never && !note.broken && !busy && note.pull === null;
  const changed = note.changed || (none && props.changed);
  const [open, notOpened] = useBrowser(props.host.publisher);
  return (
    <div className="banner-note warn" role="alert" data-testid="note">
      <strong>{none ? NONE : saysOf(note)}</strong>{" "}
      {note.pull === null ? (
        <>
          {busy
            ? null
            : note.broken === "no-note"
              ? note.id === ""
                ? "Nobody can say whether a publish was noted there: look on GitHub first. "
                : "Nobody knows which publish it was of: look on GitHub first. "
              : changed
                ? `Somebody changed its branch meanwhile, so it holds something else than what was reviewed. Don't remove it on GitHub before you have looked at ${WHAT_AND_WHOSE} `
                : `${none || note.never ? "Its" : "If it has no pull request, its"} branch may still be there. ${LOOK_FIRST} `}
          <SeeBranch branch={note.branch} open={open} />
        </>
      ) : (
        <>
          Look at it before anybody merges it. <SeePull pull={note.pull} open={open} />
        </>
      )}
      {note.branch ? (
        <p className="small">
          Chosen for it:{" "}
          {note.versions.map((v, i) => (
            <span key={`${v.folder}/${v.id}@${v.version}`}>
              {i ? ", " : null}
              <code>{`${v.folder}/${v.id}@${v.version}`}</code>
            </span>
          ))}
          . Reviewed commit <code>{note.name}</code>.
        </p>
      ) : null}
      {props.children}
      {notOpened}
      {busy ? (
        <>
          {busy === "unknown" ? (
            <>
              <p>
                The file by which editor windows know of each other can't be used. Nothing can be
                published or forgotten until it can.
              </p>
              <Details>
                <code>{note.path}</code>
              </Details>
            </>
          ) : null}
          <button type="button" onClick={() => void props.session.refresh()}>
            Look again
          </button>
        </>
      ) : (
        <>
          {note.broken === "no-note" ? (
            <>
              <p>
                It is <code>{note.id === "" ? note.place : fileOf(note)}</code>. Nothing can be
                published until it is set aside: it gets another name there, and nothing in it is
                changed.
              </p>
              <Details>
                <code>{note.path}</code>
              </Details>
            </>
          ) : note.mark === null ? (
            <>
              <p>Nothing can be published until it is read.</p>
              <Details>
                <code>{note.path}</code>
              </Details>
            </>
          ) : (
            <p>
              {note.broken ? "Nothing can be published until it is forgotten. " : null}
              Forgetting it removes only the note on this computer. GitHub is not changed.
            </p>
          )}
          <Forget
            {...props}
            label={note.broken === "no-note" ? "Set it aside" : "Forget this note"}
          />
        </>
      )}
    </div>
  );
}

/** What an earlier version of the app noted: a line for each, and nothing of how it stands. */
export function Earlier(props: Props & { notes: readonly PublishNote[] }) {
  const { notes, ...rest } = props;
  const [open, notOpened] = useBrowser(props.host.publisher);
  if (!notes.length) return null;
  return (
    <div className="banner-note" role="note" data-testid="earlier">
      <ul>
        {notes.map((note) => (
          <li key={`${note.place} ${note.id}`} data-testid="earlier-note">
            {note.branch ? (
              <>
                <code>{note.branch}</code> Started with an earlier version.
              </>
            ) : (
              "Note of an earlier version."
            )}{" "}
            <button
              type="button"
              className="link"
              onClick={() =>
                note.pull === null ? open("branch", note.branch) : open("pull", note.pull)
              }
            >
              Look on GitHub
            </button>{" "}
            <Forget {...rest} note={note} label="Forget" />
            {note.path === null ? null : (
              <Details>
                <code>{note.path}</code>
              </Details>
            )}
          </li>
        ))}
      </ul>
      Close earlier versions of the editor before you publish: one that is open may still be
      publishing, and that can't always be seen from here. Forgetting one of these removes only its
      note on this computer. GitHub is not changed.
      {notOpened}
    </div>
  );
}
