import {
  type ActionCatalog,
  applyStyle,
  type FlowGraph,
  type Issue,
  issueNodeId,
  type LocatedIssue,
  type NodeKind,
  type SourceAdapter,
  type SourceEditor,
  stableStringify,
  styleOf,
  type TextStyle,
  uniqueStepId,
  validateText,
  writeLike,
} from "@flow-editor/core";

export interface StoreOptions<Doc> {
  adapter: SourceAdapter<Doc>;
  catalog: ActionCatalog;
  knownFlows?: ReadonlyMap<string, readonly string[]>;
  /** The shipped text of the flow, for the version rules. */
  shipped?: string;
  /** The engine version to check against; the catalog's current one when not given. */
  engine?: number;
  /** The file's path relative to the checkout, for sources that tie a path to the id. */
  file?: string;
  /** Clock for merging quick edits; tests pass their own. */
  now?: () => number;
}

export interface EditorState<Doc> {
  path: string | null;
  /** Not yet written to its path (imported or duplicated). */
  isNew: boolean;
  /** The text the views show and edit: LF line endings, no BOM. */
  text: string;
  /** The file's style (BOM, line endings), kept on save. */
  style: TextStyle;
  dirty: boolean;
  /** The last document that parsed; the graph is derived from it. */
  doc: Doc | null;
  graph: FlowGraph | null;
  /** The issues of the current text. */
  issues: LocatedIssue[];
  /** The text does not parse: `doc` and `graph` are from the last text that did. */
  stale: boolean;
  selected: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Why the last edit could not be made. */
  error: string | null;
  /** A place the JSON view should move to; `seq` changes on each request. */
  reveal: { line: number; column: number; seq: number } | null;
}

interface Good<Doc> {
  doc: Doc | null;
  graph: FlowGraph | null;
}

interface Snapshot<Doc> {
  text: string;
  selected: string | null;
  good: Good<Doc>;
}

/** How long quick edits of one field (or typing) merge into one undo step. */
const MERGE_MS = 1000;
const HISTORY_LIMIT = 500;

const normalize = (text: string) => {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return body.replace(/\r\n?/g, "\n");
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The state of one open flow. The text is the document of record: every edit, structured or
 * typed, produces a new text, and the document, graph and issues are derived from it. Undo and
 * redo keep text states. While the text does not parse, the graph keeps the last good state.
 */
export class EditorStore<Doc = unknown> {
  private readonly adapter: SourceAdapter<Doc>;
  private readonly catalog: ActionCatalog;
  private knownFlows: ReadonlyMap<string, readonly string[]> | undefined;
  private readonly shipped: string | undefined;
  private engine: number | undefined;
  private readonly file: string | undefined;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private past: Snapshot<Doc>[] = [];
  private future: Snapshot<Doc>[] = [];
  private mergeKey: string | null = null;
  private mergeAt = 0;
  /** The file as read, bytes and all. */
  private original = "";
  private savedText = "";
  private state: EditorState<Doc>;

  constructor(opts: StoreOptions<Doc>) {
    this.adapter = opts.adapter;
    this.catalog = opts.catalog;
    this.knownFlows = opts.knownFlows;
    this.shipped = opts.shipped;
    this.engine = opts.engine;
    this.file = opts.file;
    this.now = opts.now ?? (() => Date.now());
    this.state = {
      path: null,
      isNew: false,
      text: "",
      style: { bom: false, eol: "\n" },
      dirty: false,
      doc: null,
      graph: null,
      issues: [],
      stale: false,
      selected: null,
      canUndo: false,
      canRedo: false,
      error: null,
      reveal: null,
    };
  }

  getState = (): EditorState<Doc> => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  get editor(): SourceEditor<Doc> | undefined {
    return this.adapter.editor;
  }

  private set(patch: Partial<EditorState<Doc>>): void {
    const next = { ...this.state, ...patch };
    next.canUndo = this.past.length > 0;
    next.canRedo = this.future.length > 0;
    next.dirty = next.isNew || next.text !== this.savedText;
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  private derive(
    text: string,
    fallback: Good<Doc>,
  ): Pick<EditorState<Doc>, "doc" | "graph" | "issues" | "stale"> {
    let v: { doc: Doc | null; graph: FlowGraph | null; issues: LocatedIssue[] };
    try {
      v = validateText(this.adapter, text, {
        catalog: this.catalog,
        ...(this.knownFlows ? { knownFlows: this.knownFlows } : {}),
        ...(this.shipped !== undefined ? { shipped: this.shipped } : {}),
        ...(this.engine !== undefined ? { engine: this.engine } : {}),
        ...(this.file !== undefined ? { file: this.file } : {}),
      });
    } catch (e) {
      v = {
        doc: null,
        graph: null,
        issues: [{ code: "parse", severity: "error", message: message(e), line: 1, column: 1 }],
      };
    }
    if (v.doc === null) {
      return { doc: fallback.doc, graph: fallback.graph, issues: v.issues, stale: true };
    }
    return { doc: v.doc, graph: v.graph, issues: v.issues, stale: false };
  }

  private good(): Good<Doc> {
    return { doc: this.state.doc, graph: this.state.graph };
  }

  /** The selection, kept only while its step exists. */
  private keep(selected: string | null, graph: FlowGraph | null): string | null {
    return selected && graph?.nodes.some((n) => n.id === selected) ? selected : null;
  }

  open(file: { path: string | null; text: string; isNew?: boolean }): void {
    this.past = [];
    this.future = [];
    this.mergeKey = null;
    this.original = file.text;
    const text = normalize(file.text);
    this.savedText = file.isNew ? "" : text;
    const derived = this.derive(text, { doc: null, graph: null });
    this.set({
      path: file.path,
      isNew: file.isNew ?? false,
      text,
      style: styleOf(file.text),
      ...derived,
      selected: null,
      error: null,
      reveal: null,
    });
  }

  /** Records the current state for undo, unless it merges into the last step. */
  private record(merge?: string): void {
    const t = this.now();
    if (merge && merge === this.mergeKey && t - this.mergeAt < MERGE_MS) {
      this.mergeAt = t;
      return;
    }
    this.past.push({ text: this.state.text, selected: this.state.selected, good: this.good() });
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.mergeKey = merge ?? null;
    this.mergeAt = t;
  }

  /** Text typed in the JSON view. */
  setText(text: string): void {
    if (text === this.state.text) return;
    this.record("text");
    const derived = this.derive(text, this.good());
    this.set({
      text,
      ...derived,
      selected: derived.stale ? this.state.selected : this.keep(this.state.selected, derived.graph),
      error: null,
    });
  }

  /**
   * Applies a structured edit to the current document (the last good one while the text does
   * not parse). False, with `error` set, when the edit cannot be made.
   */
  edit(
    fn: (doc: Doc, editor: SourceEditor<Doc>) => Doc,
    opts: { merge?: string; select?: string | null } = {},
  ): boolean {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null) {
      this.set({ error: editor ? "nothing to edit: open a flow" : "this source is read-only" });
      return false;
    }
    let text: string;
    try {
      text = this.adapter.serialize(fn(doc, editor));
    } catch (e) {
      this.set({ error: message(e) });
      return false;
    }
    if (text === this.state.text) {
      if ("select" in opts) this.select(opts.select ?? null);
      return true;
    }
    this.record(opts.merge);
    const derived = this.derive(text, this.good());
    const selected = "select" in opts ? (opts.select ?? null) : this.state.selected;
    this.set({ text, ...derived, selected: this.keep(selected, derived.graph), error: null });
    return true;
  }

  addStep(kind: NodeKind): boolean {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null) return this.edit((d) => d);
    const ids = editor.stepIds(doc);
    const id = uniqueStepId(kind, ids);
    const after =
      this.state.selected && ids.includes(this.state.selected)
        ? this.state.selected
        : (ids[ids.length - 1] ?? null);
    return this.edit((d, ed) => ed.addStep(d, ed.newStep(kind, id, this.catalog), after), {
      select: id,
    });
  }

  removeStep(id: string): boolean {
    return this.edit((d, ed) => ed.removeStep(d, id), {
      select: this.state.selected === id ? null : this.state.selected,
    });
  }

  moveStep(id: string, to: number): boolean {
    return this.edit((d, ed) => ed.moveStep(d, id, to));
  }

  renameStep(id: string, to: string): boolean {
    return this.edit((d, ed) => ed.renameStep(d, id, to), {
      select: this.state.selected === id ? to : this.state.selected,
    });
  }

  setStepField(id: string, path: string[], value: unknown, merge?: string): boolean {
    return this.edit((d, ed) => ed.setStepField(d, id, path, value), merge ? { merge } : {});
  }

  connect(from: string, handle: string, to: string): boolean {
    return this.edit((d, ed) => ed.connect(d, from, handle, to));
  }

  setField(path: string[], value: unknown, merge?: string): boolean {
    return this.edit((d, ed) => ed.setField(d, path, value), merge ? { merge } : {});
  }

  /** The text of a copy of this flow under a new id; throws with a reason. */
  duplicateText(id: string): string {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null) throw new Error("nothing to duplicate");
    return this.adapter.serialize(editor.duplicate(doc, id));
  }

  private restore(snap: Snapshot<Doc>): void {
    const derived = this.derive(snap.text, snap.good);
    this.set({ text: snap.text, ...derived, selected: snap.selected, error: null });
  }

  undo(): void {
    const snap = this.past.pop();
    if (!snap) return;
    this.future.push({ text: this.state.text, selected: this.state.selected, good: this.good() });
    this.mergeKey = null;
    this.restore(snap);
  }

  redo(): void {
    const snap = this.future.pop();
    if (!snap) return;
    this.past.push({ text: this.state.text, selected: this.state.selected, good: this.good() });
    this.mergeKey = null;
    this.restore(snap);
  }

  select(id: string | null): void {
    if (id === this.state.selected) return;
    this.mergeKey = null;
    this.set({ selected: id });
  }

  /** Selects the step a JSON pointer is inside (the cursor in the JSON view), if any. */
  selectPointer(pointer: string): void {
    if (this.state.stale) return;
    const id = issueNodeId(
      { code: "schema", severity: "info", message: "", pointer },
      this.state.graph,
    );
    if (id && id !== this.state.selected) this.select(id);
  }

  /** Selects the issue's step and asks the JSON view to move to its place. */
  revealIssue(issue: Issue & { line?: number; column?: number }): void {
    const node = issueNodeId(issue, this.state.graph);
    this.mergeKey = null;
    this.set({
      ...(node ? { selected: node } : {}),
      reveal: {
        line: issue.line ?? 1,
        column: issue.column ?? 1,
        seq: (this.state.reveal?.seq ?? 0) + 1,
      },
    });
  }

  clearError(): void {
    if (this.state.error !== null) this.set({ error: null });
  }

  /** Checks against another engine version (a test run may target one). */
  setEngine(engine: number | undefined): void {
    if (engine === this.engine) return;
    this.engine = engine;
    this.set(this.derive(this.state.text, this.good()));
  }

  setKnownFlows(known: ReadonlyMap<string, readonly string[]>): void {
    this.knownFlows = known;
    this.set(this.derive(this.state.text, this.good()));
  }

  /**
   * The bytes to save: the file as read when the document did not change, otherwise the text
   * in the file's own line endings and BOM. Throws while the text does not parse.
   */
  fileText(): string {
    const { text, doc, stale, style } = this.state;
    if (stale || doc === null) throw new Error("the text is not valid JSON: fix it before saving");
    if (text === normalize(this.original)) return this.original;
    const parsedOriginal = this.original ? this.adapter.parse(this.original).doc : null;
    if (parsedOriginal !== null && stableStringify(parsedOriginal) === stableStringify(doc)) {
      return this.original;
    }
    if (text === this.adapter.serialize(doc) && this.original) {
      return writeLike(this.original, doc, this.adapter);
    }
    return applyStyle(text, style);
  }

  /** The file was written with {@link fileText}. */
  markSaved(path?: string): void {
    const written = this.fileText();
    this.original = written;
    this.savedText = this.state.text;
    this.set({ isNew: false, ...(path ? { path } : {}), style: styleOf(written) });
  }
}
