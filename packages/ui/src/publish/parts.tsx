/** Pieces that every part of the publish dialog is made of. */
import { type ReactNode, useState } from "react";
import { failure } from "../host.ts";
import type { PublishHost, PublishPage, PublishStep } from "./host.ts";
import { lineOf } from "./points.ts";
import type { Points } from "./session.ts";

const STAGES = ["Checking", "Reviewing", "Publishing", "Live"] as const;
export type Stage = (typeof STAGES)[number];

/** Which of them a step of the host belongs to. */
export const stageOf = (step: PublishStep): Stage =>
  step === "review"
    ? "Reviewing"
    : ["prepare", "push", "open"].includes(step)
      ? "Publishing"
      : "Checking";

/**
 * How far it is: what is done, and what goes on, waits for the person or went wrong. A publish ends
 * with its pull request. Of what is published (`live`) only that is known, and whether it is live:
 * it may have been published in another way. While a pull request is prepared, nothing here says
 * whether there is a review (`unsure`), so none is said to be done.
 */
export function Stages(props: {
  at: Stage;
  is: "now" | "asks" | "wrong" | "done";
  live?: boolean;
  unsure?: boolean;
}) {
  const stages = props.live ? STAGES.slice(2) : STAGES.slice(0, -1);
  const at = stages.indexOf(props.at);
  return (
    <ol className="publish-stages" aria-label="How far it is" data-testid="stages">
      {stages.map((name, i) => {
        const done = i < at && !(props.unsure && name === "Reviewing");
        const is = done ? "done" : i === at ? props.is : "later";
        return (
          <li key={name} data-is={is} aria-current={i === at ? "step" : undefined}>
            {name}
          </li>
        );
      })}
    </ol>
  );
}

/** What only some people want to know. Closed at first. */
export const Details = (props: { children: ReactNode }) => (
  <details className="publish-details" data-testid="publish-details">
    <summary>Details</summary>
    <div>{props.children}</div>
  </details>
);

export const Row = (props: { name: string; children: ReactNode }) => (
  <>
    <dt>{props.name}</dt>
    <dd>{props.children}</dd>
  </>
);

/** A reason of the host as a sentence of its own. */
export const sentence = (text: string) => {
  const t = text.trim();
  const said = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?:]$/.test(said) ? said : `${said}.`;
};

/** Shows a page of GitHub in the browser, and what to say when that did not work. */
export function useBrowser(
  publisher: PublishHost,
): [open: (...page: PublishPage) => void, failed: ReactNode] {
  const [error, setError] = useState<string | null>(null);
  const open = (...page: PublishPage) => {
    setError(null);
    publisher.open(...page).catch((e) => setError(failure(e)));
  };
  return [
    open,
    error === null ? null : (
      <div key="failed" className="error-note" role="alert" data-testid="browser-failed">
        GitHub could not be opened in the browser.
        <Details>{sentence(error)}</Details>
      </div>
    ),
  ];
}

/**
 * All that must still be fixed, each of them whole: what is said before the editor is closed has
 * room for some of it only. Closed at first, since most of it may be of other flows. When it can't
 * be read, what was read before stays, with a way to look again.
 */
export function OpenPoints({ points, onAgain }: { points: Points; onAgain: () => void }) {
  const { all, unread } = points;
  if (!all.length && !unread) return null;
  const many = all.length === 1 ? "One point" : `${all.length} points`;
  return (
    <div data-testid="open-points">
      {unread ? (
        <div className="banner-note warn" role="status" data-testid="points-unread">
          {all.length
            ? "The list of what must still be fixed can't be read right now. This is the last one that was read, and it may have changed. "
            : "Whether anything must still be fixed can't be read. "}
          <button type="button" onClick={onAgain}>
            Look again
          </button>
        </div>
      ) : null}
      {all.length ? (
        <details>
          <summary>{many} must still be fixed</summary>
          <ul>
            {all.map((point) => (
              <li key={JSON.stringify([point.file, point.place, point.message])}>
                {lineOf(point)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** Other open pull requests with the same files. */
export function Others(props: {
  of: readonly { number: number; title: string; sure: boolean }[];
  onPull: (number: number) => void;
}) {
  if (!props.of.length) return null;
  return (
    <div className="banner-note warn" role="note" data-testid="others">
      <strong>Somebody may be publishing the same flow.</strong> Look at this first:
      <ul>
        {props.of.map((o) => (
          <li key={o.number}>
            <button type="button" className="link" onClick={() => props.onPull(o.number)}>
              #{o.number}
            </button>{" "}
            {o.title}
            {o.sure ? null : " (GitHub doesn't give all its files, so it may not have them)"}
          </li>
        ))}
      </ul>
    </div>
  );
}
