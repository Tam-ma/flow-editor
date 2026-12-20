import type { Change } from "@flow-editor/core";

const SIGNS: Record<Change["kind"], string> = {
  added: "+",
  removed: "−",
  changed: "~",
  moved: "↕",
};

/** Those that break callers first; otherwise as they come. */
const ordered = (changes: readonly Change[]) => [
  ...changes.filter((c) => c.breaks),
  ...changes.filter((c) => !c.breaks),
];

/** The reasons that the change's own words do not say already. */
const whyOf = (c: Change) => c.why.filter((w) => w !== c.text).join("; ");

function List(props: {
  changes: readonly Change[];
  selected: string | null;
  onPick?: ((step: string) => void) | undefined;
}) {
  return (
    <ul>
      {ordered(props.changes).map((c) => {
        const { step } = c;
        const pick = step !== undefined ? props.onPick : undefined;
        // Not a change of its own, but what the others come to for a caller.
        const rule = c.about === "rule";
        const words = (
          <>
            <span
              className={rule ? "ch-sign rule" : `ch-sign ${c.kind}`}
              title={rule ? "what follows from the changes" : c.kind}
              aria-hidden="true"
            >
              {rule ? "→" : SIGNS[c.kind]}
            </span>
            <span className="ch-text">
              {rule ? `${c.text.charAt(0).toUpperCase()}${c.text.slice(1)}` : c.text}
              {c.breaks ? (
                <span className="ch-breaks">
                  <strong>Breaks callers</strong>
                  {whyOf(c) ? `: ${whyOf(c)}` : ""}
                </span>
              ) : null}
            </span>
          </>
        );
        return (
          <li key={`${c.part ?? ""}/${c.key}/${c.text}`} data-testid="change">
            {pick ? (
              <button
                type="button"
                className={step === props.selected ? "ch-pick on" : "ch-pick"}
                onClick={() => pick(step as string)}
                title={`Show ${step} in the graph`}
              >
                {words}
              </button>
            ) : (
              <div className="ch-pick">{words}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What changed, in plain words; a file's flows each under their own name. */
export function Changes(props: {
  changes: readonly Change[];
  /** The version, the note and the like. */
  stamps: readonly string[];
  /** The step that is shown. */
  selected?: string | null;
  onPick?: (step: string) => void;
}) {
  const { changes, stamps, selected = null, onPick } = props;
  const parts = [...new Set(changes.map((c) => c.part))];
  return (
    <div className="v-changes" data-testid="changes">
      {parts.map((part) => (
        <section key={part ?? ""}>
          {part !== undefined ? <h4 className="mono">{part}</h4> : null}
          <List
            changes={changes.filter((c) => c.part === part)}
            selected={selected}
            onPick={onPick}
          />
        </section>
      ))}
      {stamps.length ? <p className="v-stamps">{stamps.map((s) => `${s}.`).join(" ")}</p> : null}
    </div>
  );
}
