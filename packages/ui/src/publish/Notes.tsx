/** The notes that publishes left on this computer: a way to GitHub, and to forget them here. */
import { type ReactNode, useState } from "react";
import type { Host } from "../host.ts";
import type { PublishNote, PublishOpened } from "./host.ts";
import { sentence, useBrowser } from "./parts.tsx";
import type { PublishSession } from "./session.ts";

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
          Try again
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

const STARTED =
  "This publish was started and didn't finish. Look on GitHub whether its pull request was opened.";

const BUSY = "Another editor window may be publishing this right now.";

/** The same, when it is known that GitHub opened none. */
const NEVER = {
  refused: "This publish was started, and GitHub refused to open its pull request.",
  unasked: "This publish was started, and ended before GitHub was asked to open its pull request.",
};

/** How a pull request was opened that is to be looked at: with what, and by whom. */
export function openedAs({ contents, stranger }: Pick<PublishOpened, "contents" | "stranger">) {
  const account = "by another account than the one you said yes to.";
  if (contents === "reviewed") return `opened with what was reviewed, but ${account}`;
  const what =
    contents === "other"
      ? "opened, but not with what was reviewed."
      : "opened, and GitHub didn't say whether with what was reviewed.";
  return stranger ? `${what} It was opened ${account}` : what;
}

/** What a note says, as far as it can be read. */
function saysOf({ busy, broken, never, pull, contents, stranger }: PublishNote): string {
  if (broken === "unread") return "A note can't be read right now. Try again.";
  if (broken) return "The note of a publish is damaged, so nobody can say which one it was.";
  if (busy) return BUSY;
  if (never) return NEVER[never];
  if (pull === null) return STARTED;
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

/** The note of one publish. */
export function Note(props: Props & { note: PublishNote; children?: ReactNode }) {
  const { note } = props;
  const [open, notOpened] = useBrowser(props.host.publisher);
  return (
    <div className="banner-note warn" role="alert" data-testid="note">
      <strong>{saysOf(note)}</strong>{" "}
      {note.pull === null ? (
        <>
          {note.busy ? null : "Its branch may still be there, and can be removed on GitHub. "}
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
      {note.busy ? (
        <button type="button" onClick={() => void props.session.refresh()}>
          Look again
        </button>
      ) : (
        <>
          {note.mark === null ? (
            <p>Nothing can be published until it is read.</p>
          ) : (
            <p>Forgetting it removes only the note on this computer. GitHub is not changed.</p>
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
          <li key={`${note.place} ${note.name}`} data-testid="earlier-note">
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
          </li>
        ))}
      </ul>
      Forgetting one removes only its note on this computer. GitHub is not changed.
      {notOpened}
    </div>
  );
}
