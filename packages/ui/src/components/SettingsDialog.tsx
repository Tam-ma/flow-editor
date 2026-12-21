import type { OwnCopy, SourceId } from "@flow-editor/core";
import { type EngineChoice, engineLabel } from "../engines.ts";
import { trapTab } from "../focus.ts";
import type { GitHubStatus } from "../github.ts";
import type { CheckoutOf, Listing, Mode, Settings } from "../host.ts";
import { SOURCES, type SourceDef } from "../sources.ts";
import type { Updates } from "../updates/model.ts";
import { About } from "../updates/views.tsx";
import { type GitHubActions, GitHubSettingsSection } from "./GitHub.tsx";

const MODES: [Mode, string][] = [
  ["system", "As the system"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** Where the source's flows are read from, in words. */
function readFrom(source: SourceDef, settings: Settings, listing: Listing | null): string | null {
  if (!listing) return null;
  const { place } = listing;
  const name = source.displayName;
  if (place.kind === "flows") return `${name} flows are read from ${place.folders.join(" and ")}.`;
  const why = settings.flows
    ? `the flows folder has no ${name} flows yet`
    : "no flows folder is chosen";
  return `${name} flows are read from the ${name} folder itself, as ${why}.`;
}

/** The files of the product's folder that the open flow is checked by the editor's own copy of. */
function OwnCopies(props: {
  source: SourceDef;
  copies: OwnCopy[];
  noFolder: boolean;
  lost: boolean;
}) {
  const { source, copies } = props;
  if (!copies.length) return null;
  const name = source.displayName;
  const lacks = copies.filter((c) => c.missing).map((c) => c.file);
  const broken = copies.filter((c) => c.unusable).map((c) => c.file);
  const files = (names: string[], or = "or") =>
    names.map((f, i) => (
      <span key={f}>
        {i ? ` ${or} ` : null}
        <code>{f}</code>
      </span>
    ));
  return (
    <div className="own-copies" role="note" data-testid="own-copies">
      <p>
        {props.lost ? (
          `The ${name} folder cannot be opened, so the open flow is checked by the editor's own copy of:`
        ) : props.noFolder ? (
          `No ${name} folder is chosen, so the open flow is checked by the editor's own copy of:`
        ) : lacks.length ? (
          <>
            The {name} folder does not have {files(lacks)}
            {broken.length ? <>, and its {files(broken, "and")} cannot be used</> : null}, so the
            open flow is checked by the editor's own copy of:
          </>
        ) : broken.length ? (
          <>
            The {name} folder's {files(broken, "and")} cannot be used, so the open flow is checked
            by the editor's own copy of:
          </>
        ) : (
          `The ${name} folder lacks a file these go with, so the open flow is checked by the editor's own copy of:`
        )}
      </p>
      <ul>
        {copies.map((c) => (
          <li key={c.file}>
            {c.what} (<code>{c.file}</code>)
          </li>
        ))}
      </ul>
      <p className="muted small">{name} may refuse what passes here.</p>
    </div>
  );
}

/** A folder, in full, with what it is for and a way to choose another. */
function Folder(props: {
  id: "flows" | "product" | SourceId;
  label: string;
  path: string | undefined;
  about: string;
  disabled: boolean;
  /** Why the folder that was chosen cannot be opened now. */
  problem?: string | undefined;
  onChange: () => void;
}) {
  return (
    <div className="setting-folder">
      <div className="setting-row">
        <span className="setting-label">{props.label}</span>
        <button
          type="button"
          onClick={props.onChange}
          disabled={props.disabled}
          aria-label={`${props.path ? "Change" : "Choose"} the ${props.label.toLowerCase()}`}
          data-testid={`change-${props.id}`}
        >
          {props.path ? "Change…" : "Choose…"}
        </button>
      </div>
      <div
        className={props.path ? "setting-path mono" : "setting-path muted"}
        data-testid={`${props.id}-path`}
      >
        {props.path ?? "Not chosen"}
      </div>
      {props.problem ? (
        <p className="warn-text small" role="note" data-testid={`${props.id}-lost`}>
          {props.problem}
        </p>
      ) : null}
      <p className="muted small">{props.about}</p>
    </div>
  );
}

/**
 * Where the flows come from, the colours and the engine: what is set once and holds for every flow.
 * The flows come from GitHub, in the editor's own copy; a developer's own folders are apart, closed
 * unless they are what the settings were opened for.
 */
export function SettingsDialog(props: {
  source: SourceDef;
  /** Open at the developer's own folders, as something about one of them is to be put right. */
  folders?: boolean;
  settings: Settings | null;
  listing: Listing | null;
  /** The editor's own copies that the flow that is open is checked by; none when none is open. */
  ownCopies: OwnCopy[];
  /** No folder of the product is chosen. */
  noFolder: boolean;
  /** Why the folder of the product that was chosen cannot be opened now. */
  lost?: string | undefined;
  engines: EngineChoice[];
  engine: number;
  onEngine: (v: number) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onChange: (what: CheckoutOf) => void;
  /** A folder is being changed. */
  busy: boolean;
  /** Real GitHub sign-in and app's own copy, when the host provides one. */
  github?: {
    status: GitHubStatus;
    actions: GitHubActions;
    onDetails: () => void;
  };
  /** The editor's updates model, for Settings › About. */
  updates?: Updates | null;
  /** Opens the note on the system's warning from Settings › About. */
  onWarning?: () => void;
  /** Something else is asked first. */
  inert?: boolean;
  onClose: () => void;
}) {
  const { source } = props;
  const settings = props.settings ?? { checkouts: {} };
  const ownFolders = !!(settings.flows || Object.values(settings.checkouts).some(Boolean));
  const name = source.displayName;
  const from = readFrom(source, settings, props.listing);
  return (
    <div className="dialog-backdrop" inert={props.inert}>
      <div
        className="dialog settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          props.onClose();
        }}
      >
        <h2 id="settings-title">Settings</h2>
        <section aria-labelledby="settings-github">
          <h3 id="settings-github">Flows from GitHub</h3>
          {props.github ? (
            <GitHubSettingsSection
              status={props.github.status}
              actions={props.github.actions}
              ownFolders={ownFolders}
              onDetails={props.github.onDetails}
            />
          ) : (
            <p className="muted" data-testid="github-slot">
              Sign in with GitHub to get the flows. The editor keeps its own copy of them.
            </p>
          )}
        </section>
        <details className="own-folders" data-testid="own-folders" open={props.folders}>
          <summary>For developers: use your own folders</summary>
          <Folder
            id="flows"
            label="Flows folder"
            path={settings.flows}
            about="The folder of the flows repository, with its flows.json: the flows of every product are read from it and saved to it."
            disabled={props.busy}
            onChange={() => props.onChange("flows")}
          />
          <Folder
            id="product"
            label={`${name} folder`}
            path={settings.checkouts[source.id]}
            about={`${name}'s own repository: its rules for checking flows, and the program that runs them.`}
            disabled={props.busy}
            problem={props.lost}
            onChange={() => props.onChange(source.id)}
          />
          {from ? (
            <p className="setting-place" data-testid="place" data-kind={props.listing?.place.kind}>
              {from}
            </p>
          ) : null}
          {ownFolders ? (
            <OwnCopies
              source={source}
              copies={props.ownCopies}
              noFolder={props.noFolder}
              lost={props.lost !== undefined}
            />
          ) : null}
          {SOURCES.filter((s) => s.id !== source.id).map((s) => (
            <Folder
              key={s.id}
              id={s.id}
              label={`${s.displayName} folder`}
              path={settings.checkouts[s.id]}
              about={`${s.displayName}'s own repository, for its flows.`}
              disabled={props.busy}
              onChange={() => props.onChange(s.id)}
            />
          ))}
        </details>
        {props.engines.length ? (
          <section aria-labelledby="settings-engine">
            <h3 id="settings-engine">Engine</h3>
            <label className="setting-row" htmlFor="settings-engine-pick">
              <span className="setting-label">Check flows for</span>
              <select
                id="settings-engine-pick"
                value={props.engine}
                onChange={(e) => props.onEngine(Number(e.target.value))}
                data-testid="engine"
              >
                {props.engines.map((e) => (
                  <option key={e.version} value={e.version}>
                    {engineLabel(e)}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted small">
              Flows are checked for what this version of {name}'s engine can run. Pick one that is
              not released yet to get a flow ready for it.
            </p>
          </section>
        ) : null}
        <section aria-labelledby="settings-colours">
          <h3 id="settings-colours">Colours</h3>
          <label className="setting-row" htmlFor="settings-mode">
            <span className="setting-label">Light or dark</span>
            <select
              id="settings-mode"
              value={props.mode}
              onChange={(e) => props.onMode(e.target.value as Mode)}
              data-testid="mode"
            >
              {MODES.map(([m, text]) => (
                <option key={m} value={m}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        </section>
        {props.updates ? (
          <About updates={props.updates} onWarning={props.onWarning ?? (() => {})} />
        ) : (
          <section className="about" aria-labelledby="about-title" data-testid="about">
            <h3 id="about-title">About</h3>
            <p>Tamma Flow Editor. This build does not update itself.</p>
          </section>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="primary"
            // biome-ignore lint/a11y/noAutofocus: the dialog is closed from here
            autoFocus
            onClick={props.onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
