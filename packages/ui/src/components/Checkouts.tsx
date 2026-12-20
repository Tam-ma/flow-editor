import type { CheckoutOf, Listing, Settings } from "../host.ts";
import type { SourceDef } from "../sources.ts";

/** The middle of a long path, elided, so both ends stay readable. */
function elide(path: string, max = 34): string {
  if (path.length <= max) return path;
  const keep = Math.floor((max - 1) / 2);
  return `${path.slice(0, keep)}…${path.slice(path.length - keep)}`;
}

/** Where the active source's flows are, in words: which folder is in use, and why. */
function inUse(source: SourceDef, settings: Settings, listing: Listing | null): string | null {
  if (!listing) return null;
  const { place } = listing;
  if (place.kind === "flows") return `Flows from ${place.folders.join(" and ")}`;
  const why = settings.flows
    ? `the flows checkout has no ${source.displayName} flows yet`
    : "no flows checkout is chosen";
  return `Flows from the old folder in the ${source.displayName} checkout: ${why}`;
}

/** The one flows checkout, the active source's product checkout, and which folder is in use. */
export function Checkouts(props: {
  source: SourceDef;
  settings: Settings | null;
  listing: Listing | null;
  onChange: (what: CheckoutOf) => void;
}) {
  const { source, listing } = props;
  const settings = props.settings ?? { checkouts: {} };
  const product = settings.checkouts[source.id];
  const use = inUse(source, settings, listing);
  const row = (what: CheckoutOf, label: string, path: string | undefined, none: string) => {
    const id = what === "flows" ? "flows" : "product";
    return (
      <div className="checkout">
        <span className="checkout-label">{label}</span>
        <span
          className={path ? "checkout-path mono" : "checkout-path muted"}
          title={path ?? ""}
          data-testid={`${id}-path`}
        >
          {path ? elide(path, 28) : none}
        </span>
        <button
          type="button"
          onClick={() => props.onChange(what)}
          aria-label={`${path ? "Change" : "Choose"} the ${label} checkout`}
          data-testid={`change-${id}`}
        >
          {path ? "Change…" : "Choose…"}
        </button>
      </div>
    );
  };
  return (
    <div className="side-section">
      <h4>Checkouts</h4>
      {row("flows", "Flows", settings.flows, "Not chosen")}
      {row(source.id, source.displayName, product, "Using bundled copies")}
      {use ? (
        <div className="checkout-hint" data-testid="place" data-kind={listing?.place.kind}>
          {use}
        </div>
      ) : null}
    </div>
  );
}
