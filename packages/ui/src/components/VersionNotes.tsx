import type { Message } from "../messages.ts";
import type { VersionState } from "../versions.ts";

/**
 * What the person should know about the open file's version: that it is published and stays as it
 * is, that nobody can say, or that its changes need a larger bump.
 */
export function versionMessages(props: {
  id: string;
  version: string;
  state: VersionState;
  /** Why it is unknown what is published. */
  why: string | null;
  /** Published versions that this folder does not have yet. */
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
}): Message[] {
  const { id, version, state, raise, taken } = props;
  const ahead = props.ahead.filter((v) => !(taken && v === version));
  const carry = props.dirty || props.differs;
  const reasons = raise?.reasons ?? [];
  const more = reasons.length > 2 ? `, and ${reasons.length - 2} more` : "";
  const newVersion = {
    label: "New version",
    run: props.onNewVersion,
    testId: "new-version",
  };
  const out: Message[] = [];
  if (taken) {
    out.push({
      key: "taken",
      level: "warn",
      testId: "taken-note",
      text: (
        <>
          <strong>
            {id} {version} is {taken === "published" ? "published" : "in this folder"} now,
          </strong>{" "}
          with other content. Yours is not saved: give it a version of its own.
        </>
      ),
      action: newVersion,
    });
  }
  if (state.published) {
    out.push({
      key: "published",
      level: "info",
      testId: "published-note",
      text: (
        <>
          <strong>
            {id} {version} is published
          </strong>{" "}
          and never changes.
          {props.differs && !props.dirty ? (
            <span data-testid="differs-note">
              {" "}
              The file in this folder is not the published one: make a new version to keep what is
              here.
            </span>
          ) : carry ? (
            " Your changes are not saved: make a new version with them."
          ) : state.draft ? (
            ` ${state.draft} is not published yet: change that one.`
          ) : (
            " To change it, make a new version."
          )}
          {state.draft && !carry ? (
            <>
              {" "}
              <button
                type="button"
                className="link"
                onClick={() => props.onOpen(state.draft as string)}
              >
                Open {state.draft}
              </button>
            </>
          ) : null}
        </>
      ),
      action: newVersion,
    });
  }
  if (state.published === null) {
    out.push({
      key: "published-unknown",
      level: "warn",
      testId: "published-unknown",
      text: (
        <>
          <strong>Nobody can say whether it is published:</strong> {props.why}. A published version
          must never change.
        </>
      ),
      action: newVersion,
    });
  }
  if (ahead.length) {
    out.push({
      key: "ahead",
      level: "warn",
      testId: "ahead-note",
      text: `${ahead.join(", ")} of ${id} ${ahead.length === 1 ? "is" : "are"} published, but not in this folder yet: update the folder before you change this flow.`,
    });
  }
  if (raise) {
    out.push({
      key: "raise",
      level: "info",
      testId: "raise-note",
      text: (
        <span title={reasons.join("\n")}>
          These changes need a higher version, {raise.raised.join(" and ")}
          {reasons.length ? ` (${reasons.slice(0, 2).join("; ")}${more})` : ""}.
        </span>
      ),
      action: {
        label: raise.raised.length === 1 ? "Raise it" : "Raise them",
        run: props.onRaise,
        testId: "raise",
      },
    });
  }
  return out;
}
