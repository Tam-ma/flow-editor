import type { SourceId } from "@flow-editor/core";
import { type ReactNode, useState } from "react";
import { trapTab } from "../focus.ts";
import type { Fetched, GitHubStatus, RunnerShown, SignInStarted } from "../github.ts";
import type { Message } from "../messages.ts";

const NAMES: Record<SourceId, string> = { desktop: "Desktop", lite: "Lite", brain: "Brain" };

const count = (n: number) => n.toLocaleString("en-US");
const shortHex = (hex: string, len: number) => (hex.length > len ? `${hex.slice(0, len)}…` : hex);
const shortCommit = (rev: string) => (rev.length > 7 ? rev.slice(0, 7) : rev);
const capitalize = (text: string) =>
  text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : "";
const asSentence = (text: string) => {
  const s = capitalize(text.trim());
  if (!s) return "";
  return /[.!?]$/.test(s) ? s : `${s}.`;
};
const formatSize = (bytes: number) => {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
};

const safeGitHubUrl = (url: string) => url.startsWith("https://github.com/");

/** Actions the GitHub views call on the App controller. */
export interface GitHubActions {
  /** Reuses the detected `gh` login after explicit user confirmation. */
  signInWithGh: (login: string) => Promise<void>;
  /** Starts the device-code flow (only when `status.appSignIn` is true). */
  startSignIn: () => Promise<void>;
  /** Opens a validated GitHub device verification URL in the system browser. */
  openVerification: (url: string) => Promise<void>;
  /** Signs out of GitHub (leaves `gh` alone and keeps the cached copy readable). */
  signOut: () => Promise<void>;
  /** Clones on first run or fetches new changes from GitHub. */
  check: () => Promise<void>;
  /** Re-reads local status without contacting GitHub (e.g. after running `gh auth login`). */
  refreshStatus: () => Promise<void>;
  /** Brings the copy up to date with changes fetched last. */
  update: () => Promise<void>;
  /** Downloads an available runner shown in Details. */
  getRunner?: (source: SourceId, shown: RunnerShown) => Promise<void>;
  /** Active device code being waited on, if any. */
  deviceCode: SignInStarted | null;
  /** Plain-word sign-in error, if any. */
  signInError: string | null;
  /** Whether a sign-in / check / update operation is in flight. */
  busy: {
    signIn: boolean;
    check: boolean;
    update: boolean;
    signOut: boolean;
    runner: SourceId | null;
  };
}

/** The device-code block shared by the gate screen and Settings. */
function DeviceCodeCard(props: { code: SignInStarted; onOpen: (url: string) => Promise<void> }) {
  const { code } = props;
  const [copied, setCopied] = useState(false);
  return (
    <section className="gate-choice" aria-labelledby="code-q" data-testid="device-code">
      <h2 id="code-q">Enter this code on GitHub</h2>
      <p className="muted small">
        Open <code data-testid="device-url">{code.url}</code> and enter this code:
      </p>
      <p className="gate-code mono">{code.code}</p>
      <div className="gate-actions">
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(code.code)
              .then(() => setCopied(true))
              .catch(() => {});
          }}
        >
          {copied ? "Copied" : "Copy the code"}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (safeGitHubUrl(code.url)) void props.onOpen(code.url);
          }}
        >
          Open GitHub
        </button>
      </div>
      <p className="muted small" role="status">
        Waiting for you to approve it on GitHub…
      </p>
    </section>
  );
}

/** The window before the flows can be shown: signing in, the first copy, or no access. */
export function GateScreen(props: {
  status: GitHubStatus;
  actions: GitHubActions;
  inert?: boolean;
  onSettings: () => void;
  /** What there is to show of publishes, if anything: that needs no sign-in. */
  publishes: { label: string; onOpen: () => void } | null;
}) {
  const { status, actions, publishes } = props;
  let body: ReactNode;
  if (
    status.account !== null &&
    (status.copy.state === "copying" || (actions.busy.check && status.copy.state === "none"))
  ) {
    body = (
      <Copying
        repository={status.repository}
        done={status.copy.state === "copying" ? status.copy.done : undefined}
        total={status.copy.state === "copying" ? status.copy.total : undefined}
      />
    );
  } else if (status.account && status.reach === "no-access") {
    body = <NoAccess status={status} actions={actions} />;
  } else if (status.account && status.copy.state === "none") {
    body = <CopyFailed status={status} actions={actions} />;
  } else {
    body = <SignIn status={status} actions={actions} />;
  }
  return (
    <main className="gate" data-testid="gate" inert={props.inert}>
      <div className="gate-card">
        <div className="gate-brand">
          <span className="brand-mark" aria-hidden>
            ⟡
          </span>
          <span>Tamma Flow Editor</span>
        </div>
        {body}
      </div>
      <div className="gate-more">
        {publishes ? (
          <button
            type="button"
            className="link"
            data-testid="publish-open"
            onClick={publishes.onOpen}
          >
            {publishes.label}
          </button>
        ) : null}
        <button
          type="button"
          className="link"
          data-testid="gate-settings"
          onClick={props.onSettings}
        >
          Settings
        </button>
      </div>
    </main>
  );
}

function SignIn(props: { status: GitHubStatus; actions: GitHubActions }) {
  const { status, actions } = props;
  const code = actions.deviceCode;
  const working = actions.busy.signIn || actions.busy.check;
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
              disabled={working}
              onClick={() => void actions.signInWithGh(status.ghLogin!)}
            >
              Yes, use {status.ghLogin}
            </button>
          </div>
        </section>
      ) : null}
      {status.appSignIn ? (
        code ? (
          <DeviceCodeCard code={code} onOpen={actions.openVerification} />
        ) : (
          <div className="gate-actions start">
            <button
              type="button"
              className={status.ghLogin ? undefined : "primary"}
              data-testid="sign-in-code"
              disabled={working}
              onClick={() => void actions.startSignIn()}
            >
              {status.ghLogin ? "Sign in as someone else" : "Sign in with GitHub"}
            </button>
          </div>
        )
      ) : null}
      {!status.ghLogin && !status.appSignIn ? (
        <div className="gate-choice">
          <p>
            Sign in with the GitHub command-line tool first: in a terminal, run{" "}
            <code>gh auth login</code>. Then come back here.
          </p>
          <div className="gate-actions">
            <button
              type="button"
              className="primary"
              disabled={working}
              onClick={() => void actions.refreshStatus()}
            >
              Check again
            </button>
          </div>
        </div>
      ) : null}
      {actions.signInError || (!status.account && status.problem) ? (
        <p className="error-note" role="alert">
          {actions.signInError ?? asSentence(status.problem!)}
        </p>
      ) : null}
    </>
  );
}

function Copying(props: { repository: string; done?: number; total?: number }) {
  const counted = props.done !== undefined && props.total !== undefined && props.total > 0;
  return (
    <>
      <h1>Getting the flows</h1>
      <p>The editor is copying the flows from GitHub to this computer. This happens once.</p>
      <progress
        className="gate-progress"
        {...(counted ? { max: props.total, value: props.done } : {})}
        aria-label="Copying the flows"
      />
      <p className="muted small" data-testid="copy-progress">
        {counted
          ? `${count(props.done!)} of ${count(props.total!)} files`
          : `Copying from ${props.repository}…`}
      </p>
    </>
  );
}

function NoAccess(props: { status: GitHubStatus; actions: GitHubActions }) {
  const { status, actions } = props;
  const login = status.account?.login ?? "This account";
  const working = actions.busy.check || actions.busy.signOut;
  return (
    <>
      <h1>No access to the flows</h1>
      <p>
        <strong className="mono">{login}</strong> cannot open{" "}
        <span className="mono">{status.repository}</span> on GitHub. Ask an owner to add you, then
        try again.
      </p>
      <div className="gate-actions start">
        <button
          type="button"
          className="primary"
          disabled={working}
          onClick={() => void actions.check()}
        >
          Try again
        </button>
        <button
          type="button"
          disabled={actions.busy.signOut}
          onClick={() => void actions.signOut()}
        >
          Sign in as someone else
        </button>
      </div>
    </>
  );
}

function CopyFailed(props: { status: GitHubStatus; actions: GitHubActions }) {
  const { status, actions } = props;
  const working = actions.busy.check || actions.busy.signOut;
  const offline = status.reach === "offline";
  return (
    <>
      <h1>{offline ? "GitHub cannot be reached" : "Could not get the flows"}</h1>
      <p>
        {status.problem
          ? asSentence(status.problem)
          : offline
            ? "Check your internet connection, then try again."
            : "The editor could not copy the flows from GitHub yet."}
      </p>
      <div className="gate-actions start">
        <button
          type="button"
          className="primary"
          disabled={working}
          onClick={() => void actions.check()}
        >
          Try again
        </button>
        <button
          type="button"
          disabled={actions.busy.signOut}
          onClick={() => void actions.signOut()}
        >
          Sign out
        </button>
      </div>
    </>
  );
}

/** The copy's state in a few words, and what can be done about it. */
export function CopyStatus(props: {
  status: GitHubStatus;
  actions: GitHubActions;
  onDetails: () => void;
  onSignIn: () => void;
}) {
  const { status, actions } = props;
  const copy = status.copy.state === "ready" ? status.copy : null;
  let tone: "ok" | "warn" | "off" = "ok";
  let words: string;
  let action: ReactNode = null;
  if (!status.account) {
    tone = "warn";
    words = "Signed out";
    action = (
      <button
        type="button"
        disabled={actions.busy.signIn}
        onClick={props.onSignIn}
        data-testid="status-sign-in"
      >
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
      <button
        type="button"
        disabled={actions.busy.update}
        onClick={() => void actions.update()}
        data-testid="update"
      >
        {actions.busy.update ? "Updating…" : "Update"}
      </button>
    );
  } else {
    words = "Up to date";
  }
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

/** The one message about the GitHub copy for the unified MessageBar, when there is one to give. */
export function copyMessage(
  status: GitHubStatus,
  onDetails: () => void,
  onSignIn: () => void,
): Message | null {
  const copy = status.copy.state === "ready" ? status.copy : null;
  if (!copy) return null;
  if (!status.account) {
    return {
      key: "github-copy",
      level: "warn",
      testId: "github-note",
      brief: "Signed out of GitHub",
      text: status.problem
        ? `${asSentence(status.problem)} You can still read and edit the flows on this computer.`
        : "You are signed out. You can still read and edit the flows on this computer; sign in to get new changes and to publish.",
      action: { label: "Sign in", run: onSignIn },
    };
  }
  if (status.reach === "offline") {
    const checked = copy.checked ?? status.checked;
    return {
      key: "github-copy",
      level: "warn",
      testId: "github-note",
      brief: "GitHub cannot be reached",
      text: `GitHub cannot be reached. You can still read and edit the flows on this computer${checked ? `, as they were at ${checked}` : ""}. Publishing waits until you are back online.`,
    };
  }
  if (status.reach === "no-access") {
    return {
      key: "github-copy",
      level: "warn",
      testId: "github-note",
      brief: "No access to the flows on GitHub",
      text: "This GitHub account cannot open the flows any more. You can still read the copy on this computer.",
    };
  }
  const failed = status.fetched.find((f) => f.state === "failed");
  if (failed) {
    const fallback = failed.kept?.when
      ? `the copy from ${failed.kept.when}`
      : "the copy from before";
    return {
      key: "github-copy",
      level: "warn",
      testId: "github-note",
      brief: `${NAMES[failed.source]}'s ${failed.what} could not be downloaded`,
      text: `${NAMES[failed.source]}'s ${failed.what} could not be downloaded. The editor uses ${fallback} until it can.`,
      action: { label: "Details", run: onDetails },
    };
  }
  return null;
}

/** Summary of the copy's state for Settings. */
function copySummary(status: GitHubStatus, updating: boolean, checking: boolean): string {
  if (updating) return "Updating…";
  if (checking) return "Checking for changes…";
  if (status.copy.state === "copying") return "Copying from GitHub…";
  if (status.copy.state === "none") return "Not copied yet";
  if (!status.account) return "Signed out (cached copy on this computer)";
  if (status.reach === "offline") return "Offline";
  if (status.reach === "no-access") return "No access";
  if (status.copy.behind > 0) {
    return `${status.copy.behind} new ${status.copy.behind === 1 ? "change" : "changes"}`;
  }
  return "Up to date";
}

/**
 * The "Flows from GitHub" section inside SettingsDialog: account status, sign-in / sign-out,
 * copy status & folder, and Details.
 */
export function GitHubSettingsSection(props: {
  status: GitHubStatus;
  actions: GitHubActions;
  ownFolders: boolean;
  onDetails: () => void;
}) {
  const { status, actions } = props;
  const { busy } = actions;
  const copy = status.copy.state === "ready" ? status.copy : null;
  const working = busy.signIn || busy.signOut || busy.check || busy.update;
  return (
    <div className="github-settings" data-testid="github-settings">
      <div className="setting-row">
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
          <button
            type="button"
            data-testid="github-sign-out"
            disabled={busy.signOut}
            onClick={() => void actions.signOut()}
          >
            Sign out
          </button>
        ) : null}
      </div>

      {!status.account ? (
        <div className="github-sign-in-box">
          {status.ghLogin ? (
            <div className="setting-row">
              <span className="small">
                Signed in on this computer as <strong className="mono">{status.ghLogin}</strong>.
                Use that?
              </span>
              <button
                type="button"
                className="primary"
                data-testid="settings-use-gh"
                disabled={working}
                onClick={() => void actions.signInWithGh(status.ghLogin!)}
              >
                Yes, use {status.ghLogin}
              </button>
            </div>
          ) : null}
          {status.appSignIn ? (
            actions.deviceCode ? (
              <DeviceCodeCard code={actions.deviceCode} onOpen={actions.openVerification} />
            ) : (
              <div className="github-actions">
                <button
                  type="button"
                  className={status.ghLogin ? undefined : "primary"}
                  data-testid="settings-sign-in-code"
                  disabled={working}
                  onClick={() => void actions.startSignIn()}
                >
                  {status.ghLogin ? "Sign in as someone else" : "Sign in with GitHub"}
                </button>
              </div>
            )
          ) : null}
          {!status.ghLogin && !status.appSignIn ? (
            <p className="muted small">
              Sign in with the GitHub command-line tool in a terminal (<code>gh auth login</code>),
              then try again.
            </p>
          ) : null}
          {actions.signInError || status.problem ? (
            <p className="error-note small" role="alert">
              {actions.signInError ?? asSentence(status.problem!)}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="setting-folder">
        <div className="setting-row">
          <span className="setting-label">
            Kept in · {copySummary(status, busy.update, busy.check)}
          </span>
          <div className="github-actions">
            {copy && copy.behind > 0 && status.account && status.reach === "online" ? (
              <button
                type="button"
                className="primary"
                data-testid="github-update"
                disabled={working}
                onClick={() => void actions.update()}
              >
                {busy.update ? "Updating…" : "Update"}
              </button>
            ) : null}
            {status.account ? (
              <button
                type="button"
                data-testid="github-check"
                disabled={working}
                onClick={() => void actions.check()}
              >
                {busy.check ? "Checking…" : "Check for changes"}
              </button>
            ) : null}
            <button type="button" data-testid="github-details" onClick={props.onDetails}>
              Details
            </button>
          </div>
        </div>
        <div className="setting-path mono" title={status.place}>
          {status.place}
        </div>
        <p className="muted small">
          The editor's own copy of {status.repository}. Your edits are saved here until you publish
          them.
          {props.ownFolders ? " Your own folders below are used instead while chosen." : ""}
        </p>
      </div>
    </div>
  );
}

/** What the copy is at, and the version and checksum of every source's rules and runner. */
export function DetailsDialog(props: {
  status: GitHubStatus;
  actions?: GitHubActions;
  onClose: () => void;
}) {
  const { status, actions } = props;
  const copy = status.copy.state === "ready" ? status.copy : null;
  const checked = copy?.checked ?? status.checked;
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="details-title"
        data-testid="details"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          props.onClose();
        }}
      >
        <h2 id="details-title">Details</h2>
        <section className="details-part" aria-labelledby="d-copy">
          <h3 id="d-copy">Flows</h3>
          <dl className="details-list">
            <dt>Repository</dt>
            <dd className="mono">{status.repository}</dd>
            <dt>Commit</dt>
            <dd className="mono" title={copy?.revision}>
              {copy ? shortCommit(copy.revision) : "None yet"}
            </dd>
            <dt>Last checked</dt>
            <dd>{checked ?? "Never"}</dd>
            <dt>Account</dt>
            <dd>
              {status.account
                ? `${status.account.login}, ${status.account.via === "gh" ? "through gh" : "signed in in the app"}`
                : "Signed out"}
            </dd>
            {status.problem ? (
              <>
                <dt>Last problem</dt>
                <dd>{asSentence(status.problem)}</dd>
              </>
            ) : null}
          </dl>
        </section>
        <section className="details-part" aria-labelledby="d-tools">
          <h3 id="d-tools">Rules and runners</h3>
          {status.fetched.length ? (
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
                  <FetchedRow key={`${f.source}-${f.what}`} item={f} actions={actions} />
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">No rules or runners fetched yet.</p>
          )}
        </section>
        <div className="dialog-actions">
          <button
            type="button"
            className="primary"
            // biome-ignore lint/a11y/noAutofocus: the dialog only shows details
            autoFocus
            onClick={props.onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function FetchedRow(props: { item: Fetched; actions?: GitHubActions }) {
  const { item: f, actions } = props;
  const downloading = actions?.busy.runner === f.source;
  return (
    <tr data-testid={`fetched-${f.source}-${f.what}`}>
      <td>{NAMES[f.source]}</td>
      <td>{f.what === "rules" ? "Rules" : "Runner"}</td>
      <td className="mono" title={f.version ?? undefined}>
        {f.version ? shortCommit(f.version) : "None named"}
      </td>
      <td className="mono">{f.from ?? "None"}</td>
      <td>
        {f.state === "kept" ? (
          <span className="fetched-ok">
            <span aria-hidden>✓ </span>
            <span className="mono" title={f.sha256}>
              {shortHex(f.sha256, 12)}
            </span>
          </span>
        ) : f.state === "available" ? (
          <span className="fetched-available">
            <span>Ready to download ({formatSize(f.size)})</span>
            {f.what === "runner" && actions?.getRunner && f.from && f.version ? (
              <button
                type="button"
                disabled={downloading}
                onClick={() =>
                  void actions.getRunner?.(f.source, {
                    repository: f.from!,
                    commit: f.version!,
                    asset: f.asset,
                    size: f.size,
                  })
                }
              >
                {downloading ? "Downloading…" : "Download"}
              </button>
            ) : null}
          </span>
        ) : f.state === "failed" ? (
          <span className="fetched-failed" role="alert">
            {asSentence(f.why)}
            {f.detail ? ` ${asSentence(f.detail)}` : ""}{" "}
            {f.kept
              ? `Using ${shortCommit(f.kept.version)}${f.kept.when ? ` from ${f.kept.when}` : ""}.`
              : "Using what was kept from before."}
          </span>
        ) : f.state === "unpublished" ? (
          <span className="muted">{capitalize(f.why)}</span>
        ) : (
          <span className="muted">Not checked yet</span>
        )}
      </td>
    </tr>
  );
}
