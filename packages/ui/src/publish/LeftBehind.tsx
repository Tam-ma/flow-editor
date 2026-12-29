import { callersOf, leftBehind, widen } from "@flow-editor/core";
import { useState } from "react";
import { failure, type Host } from "../host.ts";
import { sourceOf } from "../sources.ts";
import { type OpenText, useKnownFlows } from "../versions/read.ts";
import { blockedWhy, type Group, groupsOf, updatedCaller } from "../versions/update.ts";
import type { Choice, PublishSource } from "./candidates.ts";

/** What the callers are looked for in, and saved to. */
export interface WithCallers extends PublishSource {
  /** The texts of every source that are open and not saved. */
  drafts: readonly OpenText[];
  /** Lists the flows again, after one was saved here. */
  onSaved(): void;
  /** Tracks an in-flight save so a restart waits until the write settles. */
  trackSave<T>(name: string, run: () => Promise<T>): Promise<T>;
}

/**
 * The flows that would not get a version that is to be published, each with a way to send it along:
 * the new version that the Versions view makes for it, saved in the checkout like any other.
 */
export function LeftBehind(props: {
  host: Host;
  from: WithCallers;
  chosen: readonly Choice[];
  /** Takes a file along that was saved here. */
  onMade: (file: string) => void;
}) {
  const { host, from, chosen } = props;
  const { source, contract, listing, reader, drafts } = from;
  const known = useKnownFlows(reader, listing, drafts);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!known) return null;
  const left = chosen.flatMap((c) => {
    const target = { source: source.id, folder: c.folder, id: c.id };
    const groups = groupsOf(callersOf(target, known.flows).filter((x) => leftBehind(x, c.version)));
    return groups.length ? [{ c, groups }] : [];
  });
  if (!left.length && !error && !known.unread.length) return null;

  const add = async (c: Choice, { first, calls }: Group) => {
    setBusy(true);
    setError(null);
    try {
      const file = await from.trackSave(first.id, async () => {
        const adapter = contract.adapter(0);
        const at = { reader, adapter, listing, catalog: contract.catalog };
        const next = await updatedCaller(at, known.flows, first.id, calls, c.version);
        const entry = listing.flows.find((e) => e.id === first.id);
        // One whose versions are all on origin/main only still has its folder.
        const folder = entry?.versions.length ? undefined : (entry?.folder ?? undefined);
        const { file } = await host.flowPath(source.id, first.id, next.version, folder);
        await host.writeFlow(
          source.id,
          { checkout: listing.place.checkout, id: first.id, version: next.version, file },
          first.id,
          next.version,
          adapter.serialize(next.doc),
          "create",
          folder,
        );
        return file;
      });
      props.onMade(file);
      from.onSaved();
    } catch (e) {
      setError(`${first.id} was not updated: ${failure(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="publish-others" data-testid="publish-behind">
      <legend>Callers that are left behind</legend>
      {left.map(({ c, groups }) => (
        <div key={c.file}>
          <p className="muted small">
            These do not take <span className="mono">{`${c.id} ${c.version}`}</span>, and go on with
            the version they have.
          </p>
          {groups.map((g) => {
            const { first, key } = g;
            const why = blockedWhy(g, source.id, drafts);
            const ranges = (of: (range: string | undefined) => string | undefined) =>
              [...new Set(g.calls.map((x) => of(x.range)))].join(", ");
            const name = key.slice(first.source.length + 1);
            return (
              <div key={key} className="publish-caller" data-testid={`publish-caller-${name}`}>
                <div>
                  <span className="mono">
                    {first.folder ?? sourceOf(first.source).displayName}/{first.id}@{first.version}
                  </span>{" "}
                  <span className="muted">
                    takes <span className="mono">{ranges((r) => r)}</span>
                  </span>
                  {why ? <div className="muted small">{why}</div> : null}
                </div>
                {why ? null : (
                  <button type="button" disabled={busy} onClick={() => void add(c, g)}>
                    Save a new version with {ranges((r) => widen(r, c.version))} and add it
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {error ? (
        <div className="error-note" role="alert">
          {error}
        </div>
      ) : null}
      {known.unread.length ? (
        <p className="muted small">
          Not read, so a call in them would not show here: {known.unread.join("; ")}.
        </p>
      ) : null}
    </fieldset>
  );
}
