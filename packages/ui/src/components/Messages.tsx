import { type Message, ordered } from "../messages.ts";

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

/** The most serious message, above the work; the others are in the problems list below. */
export function MessageBar(props: { messages: readonly Message[]; onMore: () => void }) {
  const [first, ...rest] = ordered(props.messages);
  if (!first) return null;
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

/** The messages after the first, as rows of the problems list. */
export function MessageRows(props: { messages: readonly Message[] }) {
  return ordered(props.messages)
    .slice(1)
    .map((m) => (
      <li key={m.key} className={`message-row ${m.level}`} data-testid={m.testId}>
        <span className={`sev ${m.level}`} aria-hidden />
        <span className="message-text">{m.text}</span>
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
  if (props.messages.length < 2) return null;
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
