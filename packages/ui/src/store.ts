import {
  type ActionCatalog,
  applyStyle,
  type FlowGraph,
  type Issue,
  issueNodeId,
  type LocatedIssue,
  locate,
  type NodeKind,
  type SourceAdapter,
  type SourceEditor,
  type SourceId,
  styleOf,
  type TextStyle,
  uniqueStepId,
  validateText,
  valueText,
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
  /** Why nothing here can be changed (the version is published), when that is so. */
  readOnly: string | null;
  /** Why the form and the graph only show the flow; its text can be edited. */
  locked: string | null;
  /** Why the last edit could not be made. */
  error: string | null;
  /** A place the JSON view should move to; `seq` changes on each request. */
  reveal: { line: number; column: number; seq: number } | null;
}

/** The last state whose text parsed. */
interface Good<Doc> {
  text: string;
  doc: Doc | null;
  graph: FlowGraph | null;
}

/** What a save writes: the text it was taken from, and the bytes for the file. */
export interface SavePoint {
  text: string;
  bytes: string;
}

interface Snapshot<Doc> {
  text: string;
  selected: string | null;
  good: Good<Doc>;
}

/** How long quick edits of one field (or typing) merge into one undo step. */
const MERGE_MS = 1000;
const HISTORY_LIMIT = 500;

export const normalize = (text: string) => {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return body.replace(/\r\n?/g, "\n");
};

/** Whether two files have the same text, whatever their line endings and BOM. */
export const sameText = (a: string, b: string): boolean => normalize(a) === normalize(b);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const STALE_EDIT =
  "the JSON does not parse: fix it in the JSON view, or discard the text and go back to the last version that parsed";

/** What a review found, until what it is about is changed. */
export interface ReviewNote {
  pointer: string;
  /** The JSON pointer of what it is about, and the text of that as it was reviewed. */
  at: string;
  was: string;
  severity: Issue["severity"];
  message: string;
}

let made = 0;

/**
 * The state of one open flow. The text is the document of record: every edit, structured or
 * typed, produces a new text, and the document, graph and issues are derived from it. Undo and
 * redo keep text states. While the text does not parse, the graph keeps the last good state.
 */
export class EditorStore<Doc = unknown> {
  /** Tells it from every other store. */
  readonly uid = ++made;
  private adapter: SourceAdapter<Doc>;
  private catalog: ActionCatalog;
  private knownFlows: ReadonlyMap<string, readonly string[]> | undefined;
  private shipped: string | undefined;
  /** What {@link shipped} is: the published version, or only the one before. */
  private from: "published" | "previous" = "published";
  private published: readonly unknown[] = [];
  private unpublished: readonly unknown[] = [];
  private shippedRead: { text: string; doc: Doc | null } | null = null;
  private engine: number | undefined;
  private review: readonly ReviewNote[] = [];
  private file: string | undefined;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private past: Snapshot<Doc>[] = [];
  private future: Snapshot<Doc>[] = [];
  private mergeKey: string | null = null;
  private mergeAt = 0;
  /** The file as read, bytes and all. */
  private original = "";
  /** Its text, as the views show it. */
  private originalText = "";
  /** The text of the last state that parsed, for going back to it. */
  private goodText = "";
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
      readOnly: null,
      locked: null,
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

  /** Refuses an edit of what cannot be changed, saying why. */
  private refused(): boolean {
    if (this.state.readOnly === null) return false;
    this.set({ error: this.state.readOnly });
    return true;
  }

  private set(patch: Partial<EditorState<Doc>>): void {
    const next = { ...this.state, ...patch };
    next.canUndo = this.past.length > 0;
    next.canRedo = this.future.length > 0;
    next.dirty = next.isNew || next.text !== this.savedText;
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  /**
   * The style `text` is written in. A source that cannot read a byte order mark gets none, unless
   * the text is the file's own.
   */
  private styleFor(text: string): TextStyle {
    if (text === this.originalText) return styleOf(this.original);
    const { style } = this.state;
    return style.bom && this.adapter.noByteOrderMark ? { ...style, bom: false } : style;
  }

  /**
   * What `text` holds. It is checked as it would be written, in the style it has: as the file's own
   * bytes while it is the text that was read, whatever line endings they mix.
   */
  private derive(
    shown: string,
    fallback: Good<Doc>,
    style = this.styleFor(shown),
  ): Pick<EditorState<Doc>, "doc" | "graph" | "issues" | "stale" | "style" | "locked"> {
    const text = shown === this.originalText ? this.original : applyStyle(shown, style);
    let v: { doc: Doc | null; graph: FlowGraph | null; issues: LocatedIssue[] };
    const ctx = {
      catalog: this.catalog,
      ...(this.knownFlows ? { knownFlows: this.knownFlows } : {}),
      ...(this.shipped !== undefined ? { shipped: this.shipped } : {}),
      ...(this.from === "previous" ? { measuredFrom: this.from } : {}),
      ...(this.published.length ? { published: this.published } : {}),
      ...(this.unpublished.length ? { unpublished: this.unpublished } : {}),
      ...(this.engine !== undefined ? { engine: this.engine } : {}),
      ...(this.file !== undefined ? { file: this.file } : {}),
    };
    try {
      if (this.adapter.validateWhole) {
        // The file holds more flows than the one shown, and a save writes them all.
        const { doc } = this.adapter.parse(text);
        const graph = doc === null ? null : this.adapter.toGraph(doc, this.catalog);
        v = { doc, graph, issues: this.adapter.validateWhole(text, ctx) };
      } else v = validateText(this.adapter, text, ctx);
    } catch (e) {
      v = {
        doc: null,
        graph: null,
        issues: [{ code: "parse", severity: "error", message: message(e), line: 1, column: 1 }],
      };
    }
    if (v.doc === null) {
      const { doc, graph } = fallback;
      return { doc, graph, issues: v.issues, stale: true, style, locked: this.lockOf(doc) };
    }
    const { doc, graph } = v;
    const issues = [...v.issues, ...this.reviewed(text)];
    return { doc, graph, issues, stale: false, style, locked: this.lockOf(doc) };
  }

  private lockOf(doc: Doc | null): string | null {
    return doc === null ? null : (this.adapter.editor?.locked?.(doc) ?? null);
  }

  /** What a review found, as far as that has not been changed since. */
  private reviewed(text: string): LocatedIssue[] {
    return this.review
      .filter(({ at, was }) => valueText(text, at) === was)
      .map(({ pointer, severity, message }) => ({
        ...{ code: "review" as const, severity, message, pointer },
        ...locate(text, pointer),
      }));
  }

  private good(): Good<Doc> {
    return { text: this.goodText, doc: this.state.doc, graph: this.state.graph };
  }

  /** Sets the state, keeping the text of the last state that parsed. */
  private apply(
    patch: Partial<EditorState<Doc>> & { text: string; stale: boolean },
    good: Good<Doc>,
  ): void {
    this.goodText = patch.stale ? good.text : patch.text;
    this.set(patch);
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
    this.originalText = text;
    this.savedText = file.isNew ? "" : text;
    const derived = this.derive(text, { text: "", doc: null, graph: null }, styleOf(file.text));
    this.apply(
      {
        path: file.path,
        isNew: file.isNew ?? false,
        text,
        ...derived,
        selected: null,
        error: null,
        reveal: null,
      },
      { text: "", doc: null, graph: null },
    );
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
    if (text === this.state.text || this.refused()) return;
    this.record("text");
    const good = this.good();
    const derived = this.derive(text, good);
    this.apply(
      {
        text,
        ...derived,
        selected: derived.stale
          ? this.state.selected
          : this.keep(this.state.selected, derived.graph),
        error: null,
      },
      good,
    );
  }

  /** Discards text that does not parse and goes back to the last version that did (undoable). */
  restoreLastGood(): void {
    if (!this.state.stale || this.refused()) return;
    this.mergeKey = null;
    this.record();
    const good = this.good();
    const derived = this.derive(good.text, good);
    this.apply({ text: good.text, ...derived, error: null }, good);
  }

  /**
   * Applies a structured edit to the current document. Refused while the text does not parse:
   * the text being typed is never replaced behind the owner's back. False, with `error` set,
   * when the edit cannot be made. `always` is for a change of the version alone, which a flow that
   * is only shown takes too.
   */
  edit(
    fn: (doc: Doc, editor: SourceEditor<Doc>) => Doc,
    opts: { merge?: string; select?: string | null; always?: boolean } = {},
  ): boolean {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null) {
      this.set({ error: editor ? "nothing to edit: open a flow" : "this source is read-only" });
      return false;
    }
    if (this.refused()) return false;
    if (this.state.stale) {
      this.set({ error: STALE_EDIT });
      return false;
    }
    if (this.state.locked !== null && !opts.always) {
      this.set({ error: this.state.locked });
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
    // The same field of two flows of one file is two fields.
    this.record(opts.merge && `${this.state.graph?.id ?? ""} ${opts.merge}`);
    const good = this.good();
    const derived = this.derive(text, good);
    const selected = "select" in opts ? (opts.select ?? null) : this.state.selected;
    this.apply(
      { text, ...derived, selected: this.keep(selected, derived.graph), error: null },
      good,
    );
    return true;
  }

  get source(): SourceId {
    return this.adapter.source;
  }

  addStep(kind: NodeKind): boolean {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null || this.state.stale) return this.edit((d) => d);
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

  /** A document's text, as this flow's source writes it. */
  serialize(doc: unknown): string {
    return this.adapter.serialize(doc as Doc);
  }

  /** The published document the version rules compare with, when there is one that parses. */
  get shippedDoc(): Doc | null {
    if (this.shipped === undefined) return null;
    if (this.shippedRead?.text !== this.shipped) {
      this.shippedRead = { text: this.shipped, doc: this.adapter.parse(this.shipped).doc };
    }
    return this.shippedRead.doc;
  }

  /** Whether the file, as it was read or last saved, has this text, whatever its line endings. */
  hasSaved(text: string): boolean {
    return this.savedText === normalize(text);
  }

  /** The text of a copy of this flow under a new id; throws with a reason. */
  duplicateText(id: string): string {
    const editor = this.adapter.editor;
    const doc = this.state.doc;
    if (!editor || doc === null) throw new Error("nothing to duplicate");
    return this.adapter.serialize(editor.duplicate(doc, id));
  }

  /** Says why something could not be written, where the error of an edit is said. */
  report(message: string): void {
    this.set({ error: message });
  }

  private restore(snap: Snapshot<Doc>): void {
    const derived = this.derive(snap.text, snap.good);
    this.apply({ text: snap.text, ...derived, selected: snap.selected, error: null }, snap.good);
  }

  undo(): void {
    if (this.refused()) return;
    const snap = this.past.pop();
    if (!snap) return;
    this.future.push({ text: this.state.text, selected: this.state.selected, good: this.good() });
    this.mergeKey = null;
    this.restore(snap);
  }

  redo(): void {
    if (this.refused()) return;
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

  /** Moves the JSON view to a place in the document. */
  revealPointer(pointer: string): void {
    const { line, column } = locate(this.state.text, pointer);
    this.set({ reveal: { line, column, seq: (this.state.reveal?.seq ?? 0) + 1 } });
  }

  clearError(): void {
    if (this.state.error !== null) this.set({ error: null });
  }

  /** Checks against another engine version (a test run may target one). */
  setEngine(engine: number | undefined): void {
    if (engine === this.engine) return;
    this.engine = engine;
    this.rederive();
  }

  /** What the last review before a publish found in this file. */
  setReview(review: readonly ReviewNote[]): void {
    if (review === this.review || (!review.length && !this.review.length)) return;
    this.review = review;
    this.rederive();
  }

  setKnownFlows(known: ReadonlyMap<string, readonly string[]> | undefined): void {
    this.knownFlows = known;
    this.rederive();
  }

  /**
   * The published text the version rules compare with, undefined when there is none, every
   * published document, and the checkout's other versions that are not.
   */
  setShipped(
    text: string | undefined,
    published: readonly unknown[] = [],
    unpublished: readonly unknown[] = [],
    from: "published" | "previous" = "published",
  ): void {
    const same = (a: readonly unknown[], b: readonly unknown[]) =>
      a.length === b.length && a.every((d, i) => d === b[i]);
    if (
      text === this.shipped &&
      from === this.from &&
      same(published, this.published) &&
      same(unpublished, this.unpublished)
    ) {
      return;
    }
    this.shipped = text;
    this.from = from;
    this.published = published;
    this.unpublished = unpublished;
    this.rederive();
  }

  /** Why nothing here can be changed, or null when it can. */
  setReadOnly(why: string | null): void {
    if (why !== this.state.readOnly) this.set({ readOnly: why, error: null });
  }

  /** Checks against another contract: the checkout's schema or catalog was read again. */
  setContract(adapter: SourceAdapter<Doc>, catalog: ActionCatalog): void {
    if (adapter === this.adapter && catalog === this.catalog) return;
    this.adapter = adapter;
    this.catalog = catalog;
    this.rederive();
  }

  /** The file's path relative to the checkout, when it moves (saved as a new version). */
  setFile(file: string | undefined): void {
    if (file === this.file) return;
    this.file = file;
    this.rederive();
  }

  private rederive(): void {
    const good = this.good();
    this.apply({ text: this.state.text, ...this.derive(this.state.text, good) }, good);
  }

  /**
   * The bytes to save: the text as it is shown, in the file's own line endings and BOM, and the
   * file's own bytes while the text is the one that was read. Every typed change counts, also one
   * that reads the same (1 to 1.0). Throws while the text does not parse.
   */
  fileText(): string {
    const { text, doc, stale, style } = this.state;
    if (stale || doc === null) throw new Error("the text is not valid JSON: fix it before saving");
    return text === this.originalText ? this.original : applyStyle(text, style);
  }

  /**
   * What to write now: the current text and its bytes. Edits made while the write is under way
   * stay unsaved ({@link markSaved} takes the point, not the current text), and start a new
   * undo step.
   */
  savePoint(): SavePoint {
    const bytes = this.fileText();
    this.mergeKey = null;
    return { text: this.state.text, bytes };
  }

  /** The point was written (at `path`, when it moved). */
  markSaved(point: SavePoint, path?: string): void {
    this.original = point.bytes;
    this.originalText = normalize(point.bytes);
    this.savedText = point.text;
    this.mergeKey = null;
    this.set({ isNew: false, ...(path ? { path } : {}), style: styleOf(point.bytes) });
  }
}
