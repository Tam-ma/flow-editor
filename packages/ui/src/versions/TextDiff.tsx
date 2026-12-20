import { type TextDiff as Diff, diffText, insideLine, type TextLine } from "@flow-editor/core";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { plural } from "./words.ts";

/** The lines kept around a change; a longer stretch that is the same is folded. */
const AROUND = 3;

type Row =
  | { type: "same"; before: number; after: number; text: string }
  | { type: "fold"; id: number; lines: number }
  | { type: "change"; before: TextLine[]; after: TextLine[]; formatting: boolean };

function rowsOf(diff: Diff, unfolded: ReadonlySet<number>): Row[] {
  const last = diff.blocks.length - 1;
  return diff.blocks.flatMap((b, i): Row[] => {
    if (b.type === "change") return [b];
    const lines = b.lines.map((l): Row => ({ type: "same", ...l }));
    const [head, tail] = [i === 0 ? 0 : AROUND, i === last ? 0 : AROUND];
    const hidden = lines.length - head - tail;
    // A fold of one line would take as much room as the line.
    if (hidden < 2 || unfolded.has(i)) return lines;
    return [
      ...lines.slice(0, head),
      { type: "fold", id: i, lines: hidden },
      ...lines.slice(lines.length - tail),
    ];
  });
}

const SIGNS = { "-": "removed", "+": "added", "=": "" } as const;

function Line(props: {
  sign: keyof typeof SIGNS;
  numbers: (number | null)[];
  children: ReactNode;
}) {
  const { sign } = props;
  return (
    <div className="td-line" data-sign={sign}>
      {props.numbers.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a column's place is what it is
        <span key={i} className="td-n">
          {n}
        </span>
      ))}
      <span className="td-sign">
        <span aria-hidden="true">{sign === "=" ? " " : sign === "-" ? "−" : "+"}</span>
        {SIGNS[sign] ? <span className="sr-only">{SIGNS[sign]}: </span> : null}
      </span>
      <span className="code">{props.children}</span>
    </div>
  );
}

/** A changed line, with the part of it that differs from its other side marked. */
function inside(line: TextLine, other: TextLine | undefined, side: "before" | "after"): ReactNode {
  const { text } = line;
  if (!other) return text;
  const cut = side === "before" ? insideLine(text, other.text) : insideLine(other.text, text);
  const { start } = cut;
  const end = cut[side];
  // When little is the same, marking the rest says nothing.
  if (end <= start || (start === 0 && end === text.length)) return text;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

/** Two texts with their differences, side by side or one under the other. */
export function TextDiff(props: { before: string; after: string; mode: "side" | "inline" }) {
  const { before, after, mode } = props;
  const diff = useMemo(() => diffText(before, after), [before, after]);
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const side = mode === "side";
  return (
    <div className={`text-diff ${mode}`} data-testid="text-diff">
      <p className="td-sum">
        {diff.added || diff.removed
          ? `${plural(diff.added, "line")} added, ${diff.removed} removed`
          : diff.endings
            ? "Only the line endings differ."
            : "The texts are the same."}
      </p>
      {rowsOf(diff, unfolded).map((row) => {
        if (row.type === "fold") {
          return (
            <button
              key={`fold-${row.id}`}
              type="button"
              className="td-fold"
              onClick={() => setUnfolded(new Set(unfolded).add(row.id))}
            >
              Show {row.lines} more lines that are the same
            </button>
          );
        }
        if (row.type === "same") {
          const one = (numbers: number[]) => (
            <Line sign="=" numbers={numbers}>
              {row.text}
            </Line>
          );
          return side ? (
            <div key={`same-${row.after}`} className="td-pair">
              {one([row.before])}
              {one([row.after])}
            </div>
          ) : (
            <Fragment key={`same-${row.after}`}>{one([row.before, row.after])}</Fragment>
          );
        }
        const { before: was, after: now } = row;
        const key = `change-${was[0]?.n ?? "x"}-${now[0]?.n ?? "x"}`;
        const old = (l: TextLine, i: number) => (
          <Line key={`-${l.n}`} sign="-" numbers={side ? [l.n] : [l.n, null]}>
            {inside(l, now[i], "before")}
          </Line>
        );
        const fresh = (l: TextLine, i: number) => (
          <Line key={`+${l.n}`} sign="+" numbers={side ? [l.n] : [null, l.n]}>
            {inside(l, was[i], "after")}
          </Line>
        );
        return (
          <Fragment key={key}>
            {row.formatting ? <p className="td-note">Formatting only</p> : null}
            {side
              ? Array.from({ length: Math.max(was.length, now.length) }, (_, i) => {
                  const [a, b] = [was[i], now[i]];
                  return (
                    <div key={a ? `-${a.n}` : `+${b?.n}`} className="td-pair">
                      {a ? old(a, i) : <div className="td-none" />}
                      {b ? fresh(b, i) : <div className="td-none" />}
                    </div>
                  );
                })
              : [...was.map(old), ...now.map(fresh)]}
          </Fragment>
        );
      })}
    </div>
  );
}
