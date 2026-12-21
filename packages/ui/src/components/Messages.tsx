import { briefOf, listed, type Message, ordered, problemsOf } from "../messages.ts";

const ROLE = { error: "alert", warn: "status", ok: "status", info: "note" } as const;

/** What can be done about a message, and putting it away. */
function Doing(props: { message: Message }) {
  const { action, onClose } = props.message;
  return (
    <>
      {action ? (
        <button
          type="button"
          onClick={action.run}
          disabled={action.disabled}
          data-testid={action.testId}
        >
          {action.label}
        </button>
      ) : null}
      {onClose ? (
        <button
          type="button"
          className="link close"
          onClick={onClose}
          aria-label="Put this message away"
        >
          ×
        </button>
      ) : null}
    </>
  );
}

/**
 * The most serious message, above the work; the others are in the problems list below. With the
 * problems list there (`panel`), every problem is in it: nothing above the work says it again while
 * the list is seen, and one short line points to it while it is scrolled away.
 */
export function MessageBar(props: {
  messages: readonly Message[];
  onMore: () => void;
  panel?: "seen" | "away" | undefined;
}) {
  const problems = props.panel ? problemsOf(props.messages) : [];
  const [worst] = problems;
  if (worst) {
    if (props.panel === "seen") return null;
    const more = problems.length - 1;
    return (
      <div className={`banner message brief ${worst.level}`} role="status" data-testid="brief">
        <span className="message-text">
          {briefOf(worst)}
          {more ? ` · ${more} more in Problems` : ""}
        </span>
        <button type="button" className="link more" onClick={props.onMore}>
          Show in Problems
        </button>
      </div>
    );
  }
  const [first] = ordered(props.messages);
  if (!first) return null;
  const rest = listed(props.messages);
  return (
    <div
      className={`banner message ${first.level}`}
      role={ROLE[first.level]}
      data-testid={first.testId}
    >
      <span className="message-text">{first.text}</span>
      {rest.length ? (
        <button type="button" className="link more" onClick={props.onMore}>
          {rest.length} more below
        </button>
      ) : null}
      <Doing message={first} />
    </div>
  );
}

/** The problems after the first message, or every problem (`all`), as rows of the problems list. */
export function MessageRows(props: { messages: readonly Message[]; all?: boolean }) {
  return (props.all ? problemsOf(props.messages) : listed(props.messages)).map((m) => (
    <li key={m.key} className={`message-row ${m.level}`} data-testid={m.testId}>
      <span className={`sev ${m.level}`} aria-hidden />
      <span className="message-text" role={ROLE[m.level]}>
        {m.text}
      </span>
      <span className="message-do">
        <Doing message={m} />
      </span>
    </li>
  ));
}

/** The id of the list the "more below" of the bar goes to. */
export const PROBLEMS = "problems";

/** The messages after the first, where there is no problems list: no flow open, Versions. */
export function MessageList(props: { messages: readonly Message[] }) {
  if (listed(props.messages).length === 0) return null;
  return (
    <section
      className="issues messages-only"
      aria-label="Messages"
      id={PROBLEMS}
      tabIndex={-1}
      data-testid="problems-more"
    >
      <ul className="issue-list">
        <MessageRows messages={props.messages} />
      </ul>
    </section>
  );
}
