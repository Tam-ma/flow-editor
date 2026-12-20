import type { SourceId } from "@flow-editor/core";
import { type ReactNode, useState } from "react";
import { trapTab } from "../focus.ts";
import type { DeviceCode, Fetched, GitHubHost, GitHubStatus } from "../github.ts";
import type { CheckoutOf, Mode } from "../host.ts";

const NAMES: Record<SourceId, string> = { desktop: "Desktop", lite: "Lite", brain: "Brain" };

const count = (n: number) => n.toLocaleString("en-US");

/** The window before the flows can be shown: signing in, the first copy, or no access. */
export function GateScreen(props: {
  status: GitHubStatus;
  github: GitHubHost;
  onSettings: () => void;
}) {
  const { status } = props;
  let body: ReactNode;
  if (status.copy.state === "copying")
    body = <Copying done={status.copy.done} total={status.copy.total} />;
  else if (status.reach === "no-access") body = <NoAccess status={status} github={props.github} />;
  else body = <SignIn status={status} github={props.github} />;
  return (
    <main className="gate" data-testid="gate">
      <div className="gate-card">
        <div className="gate-brand">
          <span className="brand-mark" aria-hidden>
            ⟡
          </span>
          <span>Tamma Flow Editor</span>
        </div>
        {body}
      </div>
      <button type="button" className="link gate-settings" onClick={props.onSettings}>
        Settings
      </button>
    </main>
  );
}

function SignIn(props: { status: GitHubStatus; github: GitHubHost }) {
  const { status, github } = props;
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (f: () => Promise<unknown>) => () =>
    void f().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  return (
    <>
      <h1>Sign in to GitHub</h1>
      <p>
        The editor keeps its own copy of the flows from GitHub on this computer, and publishes your
        changes with your GitHub account.
      </p>
      {status.ghLogin ? (
        <section className="gate-choice" aria-labelledby="gh-q">
          <h2 id="gh-q">
            You are already signed in to GitHub on this computer as{" "}
            <strong className="mono">{status.ghLogin}</strong>. Use that?
          </h2>
          <p className="muted small">
            The editor then asks the GitHub command-line tool each time it needs GitHub. It never
            sees your password.
          </p>
          <div className="gate-actions">
            <button
              type="button"
              className="primary"
              data-testid="use-gh"
              onClick={run(() => github.signInWithGh())}
            >
              Yes, use {status.ghLogin}
            </button>
          </div>
        </section>
      ) : null}
      {status.appSignIn ? (
        code ? (
          <section className="gate-choice" aria-labelledby="code-q" data-testid="device-code">
            <h2 id="code-q">Enter this code on GitHub</h2>
            <p className="gate-code mono">{code.code}</p>
            <div className="gate-actions">
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(code.code).catch(() => {})}
              >
                Copy the code
              </button>
              <button type="button" className="primary" onClick={() => window.open(code.url)}>
                Open GitHub
              </button>
            </div>
            <p className="muted small" role="status">
              Waiting for you to approve it on GitHub…
            </p>
          </section>
        ) : (
          <div className="gate-actions start">
            <button
              type="button"
              className={status.ghLogin ? undefined : "primary"}
              data-testid="sign-in-code"
              onClick={run(async () => setCode(await github.startSignIn()))}
            >
              {status.ghLogin ? "Sign in as someone else" : "Sign in with GitHub"}
            </button>
          </div>
        )
      ) : null}
      {!status.ghLogin && !status.appSignIn ? (
        <p className="gate-choice">
          Sign in with the GitHub command-line tool first: in a terminal, run{" "}
          <code>gh auth login</code>. Then come back here.
        </p>
      ) : null}
      {error ? (
        <p className="error-note" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function Copying(props: { done: number; total: number }) {
  return (
    <>
      <h1>Getting the flows</h1>
      <p>The editor is copying the flows from GitHub to this computer. This happens once.</p>
      <progress
        className="gate-progress"
        max={props.total}
        value={props.done}
        aria-label="Copying the flows"
      />
      <p className="muted small" data-testid="copy-progress">
        {count(props.done)} of {count(props.total)} files
      </p>
    </>
  );
}

function NoAccess(props: { status: GitHubStatus; github: GitHubHost }) {
  const { status, github } = props;
  const login = status.account?.login ?? "This account";
  return (
    <>
      <h1>No access to the flows</h1>
      <p>
        <strong className="mono">{login}</strong> cannot open{" "}
        <span className="mono">{status.repository}</span> on GitHub. Ask an owner to add you, then
        try again.
      </p>
      <div className="gate-actions start">
        <button type="button" className="primary" onClick={() => void github.check()}>
          Try again
        </button>
        <button type="button" onClick={() => void github.signOut()}>
          Sign in as someone else
        </button>
      </div>
    </>
  );
}

/** The copy's state in a few words, and what can be done about it. */
export function CopyStatus(props: {
  status: GitHubStatus;
  github: GitHubHost;
  onDetails: () => void;
  onSignIn: () => unknown;
}) {
  const { status, github } = props;
  const copy = status.copy.state === "ready" ? status.copy : null;
  let tone: "ok" | "warn" | "off" = "ok";
  let words: string;
  let action: ReactNode = null;
  if (!status.account) {
    tone = "warn";
    words = "Signed out";
    action = (
      <button type="button" onClick={() => void props.onSignIn()} data-testid="status-sign-in">
        Sign in
      </button>
    );
  } else if (status.reach === "offline") {
    tone = "off";
    words = "Offline";
  } else if (status.reach === "no-access") {
    tone = "warn";
    words = "No access";
  } else if (copy && copy.behind > 0) {
    tone = "warn";
    words = `${copy.behind} new ${copy.behind === 1 ? "change" : "changes"}`;
    action = (
      <button type="button" onClick={() => void github.update()} data-testid="update">
        Update
      </button>
    );
  } else words = "Up to date";
  return (
    <div className="side-section copy-status" data-testid="copy-status">
      <div className="copy-row">
        <span className={`copy-dot ${tone}`} aria-hidden />
        <span className="copy-words" data-testid="copy-words">
          {words}
        </span>
        {action}
        <button type="button" className="copy-details" onClick={props.onDetails}>
          Details
        </button>
      </div>
    </div>
  );
}

/** The one message about the copy, when there is one to give. */
export function copyNote(status: GitHubStatus, fetchedFailed: Fetched | undefined): string | null {
  const copy = status.copy.state === "ready" ? status.copy : null;
  if (!status.account)
    return "You are signed out. You can still read and edit the flows on this computer; sign in to get new changes and to publish.";
  if (status.reach === "offline")
    return `GitHub cannot be reached. You can still read and edit the flows on this computer, as they were at ${copy?.checked ?? "the last check"}. Publishing waits until you are back online.`;
  if (status.reach === "no-access")
    return "This GitHub account cannot open the flows any more. You can still read the copy on this computer.";
  if (fetchedFailed)
    return `${NAMES[fetchedFailed.source]}'s ${fetchedFailed.what} could not be downloaded. The editor uses the copy from ${fetchedFailed.kept?.when ?? "before"} until it can.`;
  return null;
}

function Dialog(props: {
  id: string;
  title: string;
  wide?: boolean;
  /** The words of the button that closes it. */
  done?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="dialog-backdrop">
      <div
        className={props.wide ? "dialog wide" : "dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${props.id}-title`}
        data-testid={props.id}
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key === "Escape") props.onClose();
        }}
      >
        <h2 id={`${props.id}-title`}>{props.title}</h2>
        {props.children}
        <div className="dialog-actions">
          {/* biome-ignore lint/a11y/noAutofocus: the dialog only shows things */}
          <button type="button" className="primary" autoFocus onClick={props.onClose}>
            {props.done ?? "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}

const MODES: [Mode, string][] = [
  ["system", "As the system"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/**
 * Settings, laid out as the dialog of #28 (fix/plain-window) has them: a folder is its name and
 * a button on one line, the whole path under them, and what it is for. The account and the copy
 * come first; the folders are for developers. Once #28 is in main, these sections go into its
 * dialog.
 */
export function SettingsDialog(props: {
  status: GitHubStatus;
  github: GitHubHost;
  folders: Partial<Record<CheckoutOf, string>>;
  onFolder: (what: CheckoutOf) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onClose: () => void;
}) {
  const { status, github } = props;
  const rows: [CheckoutOf, string, string][] = [
    [
      "flows",
      "Flows folder",
      "A copy of the flows repository of your own, instead of the editor's.",
    ],
    [
      "desktop",
      "Desktop folder",
      "Desktop's own repository: its rules for checking flows, and the program that runs them.",
    ],
    ["lite", "Lite folder", "Lite's own repository, for its rules and its runner."],
    ["brain", "Brain folder", "Brain's own repository, for its rules and its runner."],
  ];
  return (
    <Dialog id="settings" title="Settings" done="Done" wide onClose={props.onClose}>
      <section className="settings-part" aria-labelledby="s-account">
        <h3 id="s-account">GitHub account</h3>
        <div className="settings-row">
          <span>
            {status.account ? (
              <>
                Signed in as <strong className="mono">{status.account.login}</strong>
                {status.account.via === "gh" ? ", with the GitHub command-line tool" : ""}
              </>
            ) : (
              "Signed out"
            )}
          </span>
          {status.account ? (
            <button type="button" onClick={() => void github.signOut()}>
              Sign out
            </button>
          ) : null}
        </div>
      </section>
      <section className="settings-part" aria-labelledby="s-copy">
        <h3 id="s-copy">The flows on this computer</h3>
        <div className="settings-row">
          <span className="settings-label wide">Kept in</span>
          <button type="button" onClick={() => void github.check()}>
            Check for changes
          </button>
        </div>
        <div className="settings-path mono" title={status.place}>
          {status.place}
        </div>
        <p className="muted small">
          The editor's own copy of {status.repository}. Your edits are saved here until you publish
          them.
        </p>
      </section>
      <section className="settings-part" aria-labelledby="s-dev">
        <h3 id="s-dev">For developers: folders</h3>
        <p className="muted small">
          A folder chosen here is used instead of what the editor gets from GitHub.
        </p>
        {rows.map(([what, label, about]) => {
          const path = props.folders[what];
          return (
            <div className="settings-folder" key={what} data-testid={`folder-${what}`}>
              <div className="settings-row">
                <span className="settings-label wide">{label}</span>
                <button
                  type="button"
                  onClick={() => props.onFolder(what)}
                  aria-label={`${path ? "Change" : "Choose"} the ${label.toLowerCase()}`}
                >
                  {path ? "Change…" : "Choose…"}
                </button>
              </div>
              <div className={path ? "settings-path mono" : "settings-path muted"}>
                {path ?? "None: from GitHub"}
              </div>
              <p className="muted small">{about}</p>
            </div>
          );
        })}
      </section>
      <section className="settings-part" aria-labelledby="s-colours">
        <h3 id="s-colours">Colours</h3>
        <label className="settings-row" htmlFor="s-mode">
          <span className="settings-label wide">Light or dark</span>
          <select
            id="s-mode"
            value={props.mode}
            onChange={(e) => props.onMode(e.target.value as Mode)}
          >
            {MODES.map(([m, text]) => (
              <option key={m} value={m}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </section>
    </Dialog>
  );
}

const short = (sha: string) => `${sha.slice(0, 12)}…`;

/** What the copy is at, and the version of every source's rules and runner. */
export function DetailsDialog(props: { status: GitHubStatus; onClose: () => void }) {
  const { status } = props;
  const copy = status.copy.state === "ready" ? status.copy : null;
  return (
    <Dialog id="details" title="Details" wide onClose={props.onClose}>
      <section className="settings-part" aria-labelledby="d-copy">
        <h3 id="d-copy">Flows</h3>
        <dl className="details-list">
          <dt>Repository</dt>
          <dd className="mono">{status.repository}</dd>
          <dt>Commit</dt>
          <dd className="mono">{copy?.revision ?? "None yet"}</dd>
          <dt>Last checked</dt>
          <dd>{copy?.checked ?? "Never"}</dd>
          <dt>Account</dt>
          <dd>
            {status.account
              ? `${status.account.login}, ${status.account.via === "gh" ? "through gh" : "signed in in the app"}`
              : "Signed out"}
          </dd>
        </dl>
      </section>
      <section className="settings-part" aria-labelledby="d-tools">
        <h3 id="d-tools">Rules and runners</h3>
        <table className="details-table" data-testid="fetched">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">What</th>
              <th scope="col">Version</th>
              <th scope="col">From</th>
              <th scope="col">SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {status.fetched.map((f) => (
              <tr key={`${f.source}-${f.what}`} data-testid={`fetched-${f.source}-${f.what}`}>
                <td>{NAMES[f.source]}</td>
                <td>{f.what === "rules" ? "Rules" : "Runner"}</td>
                <td className="mono">{f.version ?? "None named"}</td>
                <td className="mono">{f.from}</td>
                <td>
                  {f.state === "ok" && f.sha256 ? (
                    <span className="fetched-ok">
                      <span aria-hidden>✓ </span>
                      <span className="mono" title={f.sha256}>
                        {short(f.sha256)}
                      </span>
                    </span>
                  ) : f.state === "failed" ? (
                    <span className="fetched-failed" role="alert">
                      {f.why}.{" "}
                      {f.kept ? `Using ${f.kept.version} from ${f.kept.when}.` : "Nothing to use."}
                    </span>
                  ) : (
                    <span className="muted">{f.why}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </Dialog>
  );
}
