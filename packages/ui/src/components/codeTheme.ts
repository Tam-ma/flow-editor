/**
 * The look of the JSON editor, all of it from the app's colours (colors.css): CodeMirror's own
 * colours are for a light page, and some of them are too faint on that too.
 */
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Its parts are told apart in both modes; the page says which one it is. */
const json = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--json-name)" },
  { tag: tags.string, color: "var(--json-string)" },
  { tag: tags.number, color: "var(--json-number)" },
  { tag: tags.bool, color: "var(--json-atom)" },
  { tag: tags.null, color: "var(--json-null)" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const SEVERITY = {
  error: { color: "var(--danger)", shape: "circle(50%)" },
  warning: { color: "var(--warn-fill)", shape: "polygon(50% 4%, 100% 96%, 0 96%)" },
  info: { color: "var(--info)", shape: "inset(8%)" },
};

const ofSeverity = Object.fromEntries(
  Object.entries(SEVERITY).flatMap(([name, { color, shape }]) => [
    [`.cm-diagnostic-${name}`, { borderLeftColor: color }],
    // Both were pictures with their colours in them.
    [`.cm-lint-marker-${name}`, { content: "normal", backgroundColor: color, clipPath: shape }],
    [
      `.cm-lintRange-${name}`,
      { backgroundImage: "none", textDecoration: `underline wavy 1px ${color}` },
    ],
    [`.cm-lintPoint-${name}:after`, { borderBottomColor: color }],
  ]),
);

const look = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "12.5px",
    backgroundColor: "var(--code)",
    color: "var(--text)",
  },
  // The ring is inside, as its pane cuts off what reaches out of it.
  "&.cm-focused": { outline: "2px solid var(--focus)", outlineOffset: "-2px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--text)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": {
    backgroundColor: "var(--gutter)",
    borderRight: "1px solid var(--line)",
    color: "var(--faint)",
  },
  // See-through, or it would hide what is selected under it.
  ".cm-activeLine": { backgroundColor: "var(--code-line)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--code-line-gutter)", color: "var(--text-2)" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    { background: "var(--selection)" },
  // A fill that the text can be read on is too close to the code around it: the edge tells them
  // apart, drawn once around all the lines.
  ".cm-selectionLayer": {
    filter: ["1px 0", "-1px 0", "0 1px", "0 -1px"]
      .map((by) => `drop-shadow(${by} 0 var(--accent))`)
      .join(" "),
  },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--bracket)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "var(--danger-strong)" },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--sunken)",
    border: "1px solid var(--control)",
    color: "var(--text-2)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--raised)",
    border: "1px solid var(--control)",
    color: "var(--text)",
  },
  ".cm-diagnosticSource": { opacity: "1", color: "var(--muted)" },
  ".cm-lintRange-active": { backgroundColor: "var(--warn-strong)" },
  ...ofSeverity,
});

export const codeTheme = [look, syntaxHighlighting(json)];
