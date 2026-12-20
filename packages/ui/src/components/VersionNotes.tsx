import type { VersionState } from "../versions.ts";

/**
 * What the person should know about the open file's version: that it is published and stays as it
 * is, that nobody can say, or that its changes need a larger bump.
 */
export function VersionNotes(props: {
  id: string;
  version: string;
  state: VersionState;
  /** Why it is unknown what is published. */
  why: string | null;
  /** Versions on origin/main that the checkout does not have. */
  ahead: string[];
  /** The least its changes need, when its version is less. */
  raise: { raised: string[]; reasons: string[] } | null;
  /** Its changes are not saved. */
  dirty: boolean;
  /** The file here has another text than the published one. */
  differs: boolean;
  /** It has no file yet, and its version was taken meanwhile: published, or written here. */
  taken: "published" | "here" | null;
  onNewVersion: () => void;
  onOpen: (version: string) => void;
  onRaise: () => void;
}) {
  const { id, version, state, raise, taken } = props;
  const ahead = props.ahead.filter((v) => !(taken && v === version));
  const carry = props.dirty || props.differs;
  const reasons = raise?.reasons ?? [];
  const more = reasons.length > 2 ? `, and ${reasons.length - 2} more` : "";
  return (
    <>
      {taken ? (
        <div className="banner warn" role="note" data-testid="taken-note">
          <span>
            <strong>
              {id} {version} is {taken === "published" ? "published" : "in this checkout"} now,
            </strong>{" "}
            with other content. Yours is not saved: give it a version of its own.
          </span>
          <button type="button" onClick={props.onNewVersion} data-testid="new-version">
            New version
          </button>
        </div>
      ) : null}
      {state.published ? (
        <div className="banner info" role="note" data-testid="published-note">
          <span>
            <strong>
              {id} {version} is published
            </strong>{" "}
            and never changes.
            {props.differs && !props.dirty ? (
              <span data-testid="differs-note">
                {" "}
                This checkout's file is not the published one: make a new version to keep what is
                here.
              </span>
            ) : carry ? (
              " Your changes are not saved: make a new version with them."
            ) : state.draft ? (
              ` ${state.draft} is not published yet: change that one.`
            ) : (
              " To change it, make a new version."
            )}
          </span>
          {state.draft && !carry ? (
            <button type="button" onClick={() => props.onOpen(state.draft!)}>
              Open {state.draft}
            </button>
          ) : null}
          <button type="button" onClick={props.onNewVersion} data-testid="new-version">
            New version
          </button>
        </div>
      ) : null}
      {state.published === null ? (
        <div className="banner warn" role="note" data-testid="published-unknown">
          <span>
            <strong>Published or not is unknown:</strong> {props.why}. A published version must
            never change.
          </span>
          <button type="button" onClick={props.onNewVersion} data-testid="new-version">
            New version
          </button>
        </div>
      ) : null}
      {ahead.length ? (
        <div className="banner warn" role="note" data-testid="ahead-note">
          <span>
            {ahead.join(", ")} of {id} {ahead.length === 1 ? "is" : "are"} published, but not in
            this checkout: update the checkout before you change this flow.
          </span>
        </div>
      ) : null}
      {raise ? (
        <div className="banner info" role="note" data-testid="raise-note">
          <span title={reasons.join("\n")}>
            These changes need a higher version, {raise.raised.join(" and ")}
            {reasons.length ? ` (${reasons.slice(0, 2).join("; ")}${more})` : ""}.
          </span>
          <button type="button" onClick={props.onRaise} data-testid="raise">
            {raise.raised.length === 1 ? "Raise it" : "Raise them"}
          </button>
        </div>
      ) : null}
    </>
  );
}
