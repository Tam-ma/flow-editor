import { type ReactNode, useMemo, useState } from "react";
import type { Listing } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { Callers } from "./Callers.tsx";
import { Compare, type Pair } from "./Compare.tsx";
import { History } from "./History.tsx";
import { Releases } from "./Releases.tsx";
import { RollbackDialog } from "./RollbackDialog.tsx";
import type { AnyAdapter, OpenText, Reader, ReadVersion } from "./read.ts";
import { subjectOf } from "./scope.ts";

const PAGES = { history: "History", compare: "Compare", callers: "Callers", releases: "Releases" };
type Page = keyof typeof PAGES;

/** What is not as it was when something was asked for. */
export type Moved = "checkout" | "source" | "flow" | null;

export interface VersionsProps {
  reader: Reader;
  source: SourceDef;
  contract: SourceContract;
  listing: Listing;
  /** The open flow: its file, and which flow of it. */
  open: {
    path: string;
    flowId: string;
    version: string;
    part: number;
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    store: EditorStore<any>;
  };
  /** Every version of it, as they were last read; null until then. */
  read: readonly ReadVersion[] | null;
  /** Its folder of `flows.json`. */
  folder: string | null;
  /** The flow shown, by id, when the file holds several. */
  part: string | undefined;
  /** The texts that are open and not saved, of every source. */
  drafts: readonly (OpenText & { path: string })[];
  /** Shows a dialog over the window, or takes it away. */
  onDialog: (dialog: ReactNode) => void;
  onOpen: (version: string) => void;
  /** Starts something that takes a while: tells, later on, what moved since. */
  sinceNow: () => () => Moved;
  /** Opens a new version, not saved; a reason when it cannot. */
  onNew: (
    text: string,
    label: string,
    options: { part?: number; stay?: boolean; still?: () => boolean; since?: () => Moved },
  ) => Promise<string | null>;
  onNote: (kind: "ok" | "error", text: string) => void;
}

/** The history of the open flow, comparisons, who calls it, and the releases that run it. */
export function VersionsView(props: VersionsProps) {
  const [page, setPage] = useState<Page>("history");
  return (
    <div className="versions" data-testid="versions">
      {/* Another flow starts with its own choices, on the page that was open. */}
      <Body key={`${props.open.path} ${props.part}`} {...props} page={page} onPage={setPage} />
    </div>
  );
}

function Body(props: VersionsProps & { page: Page; onPage: (page: Page) => void }) {
  const { reader, source, contract, listing, open, read, part, drafts, page, onPage } = props;
  const { flowId, version, path, store } = open;
  const state = useEditorState(store);
  const adapter: AnyAdapter = useMemo(() => contract.adapter(open.part), [contract, open.part]);
  const { versions } = adapter;
  const { catalog } = contract;
  const [whole, setWhole] = useState(part === undefined);
  const [pair, setPair] = useState<Pair | null>(null);
  const { dirty, stale, text } = state;
  const doc = stale ? null : state.doc;
  const now = (doc && versions?.versionOf(doc)) || version;
  const fileWord = source.words.file;
  const subject = useMemo(() => {
    if (!versions || !read) return null;
    const why = doc === null ? { why: "it does not parse" } : {};
    const own: ReadVersion = { version: now, published: false, doc, text, unsaved: true, ...why };
    const files = dirty ? [own, ...read] : read;
    const of = whole || part === undefined ? {} : { part };
    return subjectOf({ versions, catalog, files, version, fileWord, ...of });
  }, [versions, catalog, read, doc, text, dirty, now, version, fileWord, whole, part]);
  if (!versions) {
    return <div className="v-empty">{source.displayName} has no versions to show.</div>;
  }

  const goBack = (to: string, file: string | undefined) => {
    if (!subject) return;
    const own = drafts.filter((d) => d.source === adapter.source && d.id === flowId);
    const others = own
      .filter((d) => d.path !== path)
      .map((d): ReadVersion => ({ ...d, published: false, text: null, unsaved: true }));
    let live = true;
    const close = () => {
      live = false;
      props.onDialog(null);
    };
    const since = props.sinceNow();
    props.onDialog(
      <RollbackDialog
        subject={{ ...subject, files: [...subject.files, ...others] }}
        to={to}
        file={file}
        onCancel={close}
        onMake={async (made) => {
          const ids = part === undefined ? -1 : (versions.parts?.(made.doc).indexOf(part) ?? -1);
          const why = await props.onNew(adapter.serialize(made.doc), "New version:", {
            part: Math.max(ids, 0),
            still: () => live,
            since,
          });
          if (!why) close();
          return why;
        }}
      />,
    );
  };

  return (
    <>
      <div className="v-top">
        <div className="v-pages" role="tablist" aria-label="Versions">
          {(Object.keys(PAGES) as Page[]).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={page === p}
              className={page === p ? "v-page active" : "v-page"}
              onClick={() => onPage(p)}
              data-testid={`versions-${p}`}
            >
              {PAGES[p]}
            </button>
          ))}
        </div>
        {part !== undefined ? (
          <fieldset className="v-scope">
            <legend className="sr-only">Versions of</legend>
            {[false, true].map((w) => (
              <label key={String(w)}>
                <input
                  type="radio"
                  name="v-scope"
                  checked={whole === w}
                  onChange={() => {
                    setWhole(w);
                    setPair(null);
                  }}
                  data-testid={w ? "scope-file" : "scope-part"}
                />
                {w ? `The whole ${fileWord} ${flowId}` : `The ${source.words.part} ${part}`}
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>
      {!subject ? (
        <div className="v-empty" role="status">
          Reading the versions…
        </div>
      ) : page === "history" ? (
        <History
          subject={subject}
          onCompare={(before, after) => {
            setPair({ before, after });
            onPage("compare");
          }}
          onOpen={props.onOpen}
          onRollback={goBack}
        />
      ) : page === "compare" ? (
        <Compare subject={subject} adapter={adapter} pair={pair} onPair={setPair} />
      ) : page === "callers" ? (
        <Callers
          reader={reader}
          adapter={adapter}
          listing={listing}
          subject={subject}
          flowId={flowId}
          folder={props.folder}
          open={{ path, version, now, dirty, editable: state.readOnly === null && !stale }}
          drafts={drafts}
          sinceNow={props.sinceNow}
          onNew={props.onNew}
          onEdit={(edit) => store.edit(edit)}
          onNote={props.onNote}
        />
      ) : (
        <Releases subject={subject} product={source.displayName} />
      )}
    </>
  );
}
