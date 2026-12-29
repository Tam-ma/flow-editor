/** The notes that publishes left on this computer: a way to GitHub, and to forget them here. */
import { type ReactNode, useState } from "react";
import type { Host } from "../host.ts";
import type { PublishNote, PublishOpened } from "./host.ts";
import { Details, sentence, useBrowser } from "./parts.tsx";
import { mayGoOn, type PublishSession } from "./session.ts";

interface Props {
  host: Host;
  session: PublishSession;
  onForgotten: (note: PublishNote) => void;
}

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
      {note.mark === null ? (
        <button type="button" onClick={() => void session.refresh()}>
          {note.broken === "no-note" ? "Look again" : "Try again"}
        </button>
      ) : (
        <button type="button" onClick={() => void forget()}>
          {props.label}
        </button>
      )}
      {refused === null ? null : (
        <div className="error-note" role="alert" data-testid="not-forgotten">
          It was not forgotten. {sentence(refused)}
        </div>
      )}
    </>
  );
}

const UNKNOWN =
  "This editor doesn't know how this publish ended. Look on GitHub whether its pull request was opened.";

/**
 * Before a branch is removed. The app cannot say what it has now, or even whether it made it: git may
 * not have said so, and anybody who may push can change it.
 */
export const LOOK_FIRST = "Before you remove it on GitHub, look at what is in it and whose it is.";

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
  if (never) return NEVER[never];
  if (pull === null) return busy ? BUSY[busy] : UNKNOWN;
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
export const Forgotten = () => (
  <p role="status" data-testid="forgotten">
    The note is gone. Forgetting it did not change GitHub.
  </p>
);

/** The note of one publish. */
export function Note(
  props: Props & {
    note: PublishNote;
    /** It is of this window's own publish, of which it knows that no pull request was opened. */
    none?: boolean;
    /** The same, and it saw that the branch pointed to a different commit. */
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
          {mayGoOn(note)
            ? null
            : note.broken === "no-note"
              ? note.id === ""
                ? "Nobody can say whether a publish was noted there: look on GitHub first. "
                : "Nobody knows which publish it was of: look on GitHub first. "
              : changed
                ? "When this publish stopped, the branch pointed to a different commit. Check what it contains now and whose it is before removing it. "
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
                The file by which editor windows know of each other can't be used. Until it can,
                nothing can be published, and this note can't be forgotten.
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
            <p>
              It is <code>{note.path}</code>. Nothing can be published while it is there, and the
              editor doesn't move or change it. Move it to another folder yourself, and then look
              again.
              {/* The id has every byte of the name. */}
              {note.id.startsWith("2e")
                ? " Its name starts with a dot, so your file manager may not show it."
                : null}
            </p>
          ) : note.mark === null ? (
            <>
              <p>Nothing can be published until it is read.</p>
              <Details>
                <code>{note.path}</code>
              </Details>
            </>
          ) : (
            <>
              <p>
                {note.broken ? "Nothing can be published until it is forgotten. " : null}
                Forgetting it removes only the note on this computer. GitHub is not changed.
              </p>
              {/* Two of them look the same without it. */}
              {note.broken ? (
                <Details>
                  Its file is <code>{note.name}.json</code>. The name alone doesn't prove which
                  commit was reviewed.
                </Details>
              ) : null}
            </>
          )}
          <Forget {...props} label="Forget this note" />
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
            {/* Two of them may look the same without it. */}
            <Details>
              {note.path !== null ? (
                <code>{note.path}</code>
              ) : (
                <>
                  Its file is <code>{`${note.place}/${note.name}.json`}</code>.
                </>
              )}
              {note.pull !== null ? ` Pull request #${note.pull}.` : null}
            </Details>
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
