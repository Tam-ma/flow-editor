import type { Stamped } from "@flow-editor/core";
import { type ReactNode, useMemo, useState } from "react";
import type { FlowEntry, Host, Listing } from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { Callers } from "./Callers.tsx";
import { Compare, type Pair } from "./Compare.tsx";
import { History } from "./History.tsx";
import { Releases } from "./Releases.tsx";
import { RollbackDialog } from "./RollbackDialog.tsx";
import { type AnyAdapter, type ReadVersion, useVersionFiles } from "./read.ts";
import { subjectOf } from "./scope.ts";

const PAGES = { history: "History", compare: "Compare", callers: "Callers", releases: "Releases" };
type Page = keyof typeof PAGES;

export interface VersionsProps {
  host: Host;
  source: SourceDef;
  contract: SourceContract;
  listing: Listing;
  /** The open flow: its file, and which flow of it. */
  open: {
    path: string;
    flowId: string;
    version: string;
    folder?: string;
    part: number;
    // biome-ignore lint/suspicious/noExplicitAny: any source's document
    store: EditorStore<any>;
  };
  entry: FlowEntry | undefined;
  /** The flow shown, by id, when the file holds several. */
  part: string | undefined;
  /** This source's open flows that are not saved. */
  unsaved: readonly { flowId: string; version: string }[];
  /** Shows a dialog over the window, or takes it away. */
  onDialog: (dialog: ReactNode) => void;
  onOpen: (version: string) => void;
  /** Opens a new version, not saved; a reason when it cannot. */
  onNew: (
    text: string,
    label: string,
    options: { part?: number; stay?: boolean },
  ) => Promise<string | null>;
  onNote: (text: string) => void;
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
  const { host, source, contract, listing, open, entry, part, unsaved, page, onPage } = props;
  const { flowId, version, store } = open;
  const state = useEditorState(store);
  const adapter: AnyAdapter = useMemo(() => contract.adapter(open.part), [contract, open.part]);
  const { versions } = adapter;
  const { catalog } = contract;
  const [whole, setWhole] = useState(part === undefined);
  const [pair, setPair] = useState<Pair | null>(null);
  const read = useVersionFiles(host, adapter, entry);
  const { dirty, isNew, stale, text } = state;
  const doc = stale ? null : state.doc;
  const ahead = entry?.ahead ?? NONE;
  const subject = useMemo(() => {
    if (!versions || !read) return null;
    const open: ReadVersion = {
      version: (doc && versions.versionOf(doc)) ?? version,
      published: false,
      doc,
      text,
      unsaved: true,
      ...(doc === null ? { why: "it does not parse" } : {}),
    };
    const files = dirty || isNew ? [open, ...read] : read;
    const of = whole ? {} : { part };
    return subjectOf({ versions, catalog, files, ahead, version, ...(of as { part?: string }) });
  }, [versions, catalog, read, doc, text, dirty, isNew, ahead, version, whole, part]);
  if (!versions) {
    return <div className="v-empty">{source.displayName} has no versions to show.</div>;
  }

  const make = (id: string, made: Stamped<unknown>, stay: boolean, at?: number) =>
    props.onNew(
      adapter.serialize(made.doc),
      stay ? `${id}:` : "New version:",
      stay ? { stay } : { ...(at === undefined ? {} : { part: at }) },
    );
  const goBack = (to: string) => {
    if (!subject) return;
    const taken = [...ahead, ...unsaved.filter((s) => s.flowId === flowId).map((s) => s.version)];
    props.onDialog(
      <RollbackDialog
        subject={subject}
        to={to}
        taken={taken}
        onCancel={() => props.onDialog(null)}
        onMake={async (made) => {
          const ids = part === undefined ? -1 : (versions.parts?.(made.doc).indexOf(part) ?? -1);
          const why = await make(flowId, made, false, Math.max(ids, 0));
          if (!why) props.onDialog(null);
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
                {w
                  ? `The whole ${source.words.file} ${flowId}`
                  : `The ${source.words.part} ${part}`}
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
          fileWord={source.words.file}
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
          host={host}
          adapter={adapter}
          listing={listing}
          subject={subject}
          flowId={flowId}
          folder={entry ? entry.folder : (open.folder ?? null)}
          open={{ version, doc, editable: state.readOnly === null && !stale }}
          unsaved={new Set(unsaved.map((s) => s.flowId))}
          onMake={make}
          onEdit={(edit) => store.edit(edit)}
          onDone={props.onNote}
        />
      ) : (
        <Releases subject={subject} product={source.displayName} />
      )}
    </>
  );
}
const NONE: string[] = [];
