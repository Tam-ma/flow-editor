import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { type Diagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import { Compartment, EditorSelection, EditorState, type Text } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { type LocatedIssue, pointerAt } from "@flow-editor/core";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";

/** The document position of a 1-based line and column, clamped to the text. */
function offsetAt(doc: Text, line: number, column: number): number {
  const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
  return Math.min(l.from + Math.max(column - 1, 0), l.to);
}

function diagnostics(doc: Text, issues: LocatedIssue[]): Diagnostic[] {
  return issues
    .filter((i) => i.line !== undefined)
    .map((i) => {
      const from = offsetAt(doc, i.line ?? 1, i.column ?? 1);
      const line = doc.lineAt(from);
      const to = from < line.to ? line.to : Math.min(from + 1, doc.length);
      return {
        from,
        to: Math.max(to, from),
        severity: i.severity === "info" ? "info" : i.severity,
        source: i.code,
        message: i.message,
      };
    });
}

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "#fff" },
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    lineHeight: "1.55",
  },
  ".cm-gutters": { backgroundColor: "#f7f8fa", borderRight: "1px solid #e3e7ee", color: "#8a94a6" },
  ".cm-activeLine": { backgroundColor: "#f3f6fc" },
  ".cm-activeLineGutter": { backgroundColor: "#e9eef8" },
});

/**
 * The flow's JSON in CodeMirror, with lint markers at each issue's line and column. Typing
 * writes to the store; edits made elsewhere replace the text here. Undo is the store's.
 */
export function JsonView(props: {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
}) {
  const { store } = props;
  const state = useEditorState(store);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const applying = useRef(false);
  const readOnly = useRef(new Compartment());

  // The view is made once per store. In a layout effect, as are the next two: one that came later
  // would let what is typed at once go to the flow that was here before.
  useLayoutEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: store.getState().text,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          foldGutter(),
          lintGutter(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          json(),
          keymap.of([indentWithTab, ...defaultKeymap]),
          EditorState.tabSize.of(2),
          theme,
          readOnly.current.of(EditorState.readOnly.of(store.getState().readOnly !== null)),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            "aria-label": "Flow JSON",
            "data-testid": "json-input",
          }),
          EditorView.updateListener.of((u) => {
            if (applying.current) return;
            if (u.docChanged) store.setText(u.state.doc.toString());
            else if (u.selectionSet && u.view.hasFocus) {
              // The cursor moved in the JSON: select the step it is in.
              store.selectPointer(pointerAt(u.state.doc.toString(), u.state.selection.main.head));
            }
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, [store]);

  // A published version is shown, selected and copied, but not typed in.
  useLayoutEffect(() => {
    const locked = EditorState.readOnly.of(state.readOnly !== null);
    view.current?.dispatch({ effects: readOnly.current.reconfigure(locked) });
  }, [state.readOnly]);

  // Follow the store's text (structured edits, undo, another flow).
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current === state.text) return;
    applying.current = true;
    const head = Math.min(v.state.selection.main.head, state.text.length);
    v.dispatch({
      changes: { from: 0, to: current.length, insert: state.text },
      selection: EditorSelection.cursor(head),
    });
    applying.current = false;
  }, [state.text]);

  // Lint markers from the issues of the current text.
  useEffect(() => {
    const v = view.current;
    if (!v || v.state.doc.toString() !== state.text) return;
    v.dispatch(setDiagnostics(v.state, diagnostics(v.state.doc, state.issues)));
  }, [state.issues, state.text]);

  // Move to an issue the owner picked.
  useEffect(() => {
    const v = view.current;
    const r = state.reveal;
    if (!v || !r) return;
    const pos = offsetAt(v.state.doc, r.line, r.column);
    v.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
  }, [state.reveal]);

  return <div className="json" data-testid="json" ref={host} />;
}
