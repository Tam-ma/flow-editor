import { useEffect, useState, useSyncExternalStore } from "react";
import { trapTab } from "../focus.ts";
import { noted, type Snapshot, type System, type UpdateState, type Updates } from "./model.ts";

export const RELEASES_AT = "github.com/Tam-ma/flow-editor/releases";
/** Where the releases are, never broken across lines. */
const RELEASES = <span className="nowrap">{RELEASES_AT}</span>;

export function useUpdates(updates: Updates): Snapshot {
  return useSyncExternalStore(updates.subscribe, updates.get, updates.get);
}

/** When it last looked, in words. */
function checkedAt(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "Checked just now.";
  if (minutes < 60) return `Checked ${minutes} minute${minutes === 1 ? "" : "s"} ago.`;
  const t = new Date(at);
  return `Checked at ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}.`;
}

/** What was said when it failed, as the updater said it, behind a button. */
function Details(props: { text: string; id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="link"
        aria-expanded={open}
        aria-controls={props.id}
        onClick={() => setOpen((o) => !o)}
      >
        Details
      </button>
      {open ? (
        <pre className="update-details" id={props.id} data-testid="update-details">
          {props.text}
        </pre>
      ) : null}
    </>
  );
}

const waitingWords = (why: string[]) =>
  `Waiting to restart: ${why.join(" ")} It restarts by itself once ${why.length === 1 ? "that is" : "those are"} done.`;

/** The note over the window: a version is ready, the restart waits, or something failed. */
export function UpdateNote(props: { updates: Updates }) {
  const { updates } = props;
  const snap = useUpdates(updates);
  if (!noted(snap)) return null;
  const { state } = snap;
  if (state.kind === "ready")
    return (
      <div className="banner info update-note" role="status" data-testid="update-note">
        <span>
          <strong className="update-version">Version {state.release.version} is ready</strong>
          <span aria-hidden> · </span>
          <span className="sr-only">. </span>
          Restart the editor to update. Nothing open is lost: it waits for unsaved work.
        </span>
        <button type="button" onClick={() => void updates.restart()}>
          Restart to update
        </button>
        <button type="button" onClick={() => updates.hide()}>
          Later
        </button>
      </div>
    );
  if (state.kind === "waiting")
    return (
      <div className="banner warn update-note" role="status" data-testid="update-note">
        <span>
          <strong className="update-version">Version {state.release.version} is ready.</strong>{" "}
          {waitingWords(state.why)}
        </span>
        <button type="button" onClick={() => updates.cancelRestart()}>
          Don't restart
        </button>
      </div>
    );
  if (state.kind !== "failed") return null;
  return (
    <div className="banner update-failed update-note" role="alert" data-testid="update-note">
      <span>
        {state.says} <Details text={state.details} id="update-note-details" />
      </span>
      <button type="button" onClick={() => void updates.retry()}>
        Try again
      </button>
      <button type="button" className="link" onClick={() => updates.hide()} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

/** Where the updates are, in a line. */
function StatusLine(props: { state: UpdateState; updates: Updates }) {
  const { state, updates } = props;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  switch (state.kind) {
    case "idle":
      return <p>Not checked yet.</p>;
    case "off":
      return (
        <p>
          This build does not update itself: it is not an installed release. Install one from the
          releases page to get updates.
        </p>
      );
    case "checking":
      return <p>Checking for updates…</p>;
    case "current":
      return (
        <p>
          <span className="about-ok">This is the newest version.</span>{" "}
          {checkedAt(state.at, Math.max(now, state.at))}
        </p>
      );
    case "downloading":
      return (
        <p>
          Downloading version {state.release.version}
          {state.percent === null ? "…" : `: ${state.percent}%`}
        </p>
      );
    case "ready":
      return (
        <p>
          <strong>Version {state.release.version} is ready.</strong> Restart the editor to update.
        </p>
      );
    case "waiting":
      return (
        <p>
          <strong>Version {state.release.version} is ready.</strong> {waitingWords(state.why)}
        </p>
      );
    case "restarting":
      return <p>Restarting into version {state.release.version}…</p>;
    case "failed":
      return (
        <div className="error-note about-failed" role="alert">
          {state.says} <Details text={state.details} id="about-details" />
          <button type="button" className="about-retry" onClick={() => void updates.retry()}>
            Try again
          </button>
        </div>
      );
  }
}

/** Settings › About: this version, and its updates. */
export function About(props: { updates: Updates; onWarning: () => void }) {
  const { updates } = props;
  const { state } = useUpdates(updates);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    updates.host.version().then(
      (v) => live && setVersion(v),
      () => live && setVersion("unknown"),
    );
    return () => {
      live = false;
    };
  }, [updates]);
  const release = "release" in state ? state.release : null;
  const busy = ["off", "checking", "downloading", "restarting"].includes(state.kind);
  const found = state.kind === "ready" || state.kind === "waiting";
  return (
    <section className="settings-section about" aria-labelledby="about-title" data-testid="about">
      <h3 id="about-title">About</h3>
      <div className="about-app">
        <span className="about-mark" aria-hidden>
          ⟡
        </span>
        <div>
          <div className="about-name">Tamma Flow Editor</div>
          <div className="about-version" data-testid="about-version">
            Version {version ?? "…"}
          </div>
        </div>
      </div>
      <div className="about-status" data-testid="about-status">
        <StatusLine state={state} updates={updates} />
      </div>
      {release?.notes && found ? (
        <div className="about-notes">
          <h4>What's new in {release.version}</h4>
          <p>{release.notes}</p>
        </div>
      ) : null}
      <div className="about-actions">
        {state.kind === "ready" ? (
          <button type="button" className="primary" onClick={() => void updates.restart()}>
            Restart to update
          </button>
        ) : state.kind === "waiting" ? (
          <button type="button" onClick={() => updates.cancelRestart()}>
            Don't restart
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void updates.check()}
          >
            Check for updates
          </button>
        )}
        <button type="button" onClick={props.onWarning}>
          The system's warning when it first opened
        </button>
      </div>
      <p className="muted small">
        The editor looks for a new version when it starts and every 4 hours, on {RELEASES}. Each is
        checked against the editor's own key before it installs.
      </p>
    </section>
  );
}

/** The settings: for now, only what this version is and its updates. */
export function SettingsDialog(props: {
  updates: Updates | null;
  onClose: () => void;
  onWarning: () => void;
}) {
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        data-testid="settings"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape") return;
          e.preventDefault();
          props.onClose();
        }}
      >
        <div className="settings-head">
          <h2 id="settings-title">Settings</h2>
          <button
            type="button"
            className="link"
            // biome-ignore lint/a11y/noAutofocus: the dialog starts at its way out
            autoFocus
            onClick={props.onClose}
            aria-label="Close settings"
          >
            ×
          </button>
        </div>
        {props.updates ? (
          <About updates={props.updates} onWarning={props.onWarning} />
        ) : (
          <section className="settings-section">
            <h3>About</h3>
            <p>Tamma Flow Editor. This build does not update itself.</p>
          </section>
        )}
      </div>
    </div>
  );
}

const WARNING: Record<System, { title: string; said: string[]; past: string; signer: string }> = {
  macos: {
    title: "macOS warned you about this app",
    said: [
      "“Tamma Flow Editor” Not Opened",
      "Apple could not verify “Tamma Flow Editor” is free of malware that may harm your Mac or compromise your privacy.",
    ],
    past: "You chose Done, then Open Anyway in System Settings › Privacy & Security, and confirmed with your password or Touch ID. macOS asks only once for each install.",
    signer: "The editor is not signed with an Apple Developer ID,",
  },
  windows: {
    title: "Windows warned you about this app",
    said: [
      "Windows protected your PC",
      "Microsoft Defender SmartScreen prevented an unrecognized app from starting. Running this app might put your PC at risk.",
    ],
    past: "You chose More info, then Run anyway. The publisher showed as Unknown publisher.",
    signer: "The editor is not signed by a publisher Windows knows,",
  },
};

/** Shown once, the first time the installed editor opens: what the system said, and why. */
export function FirstRunNote(props: {
  system: System;
  onClose: () => void;
  /** Settings › About, where the updates are. */
  onAbout: () => void;
}) {
  const w = WARNING[props.system];
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog first-run"
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-title"
        data-testid="first-run"
        onKeyDown={(e) => {
          trapTab(e);
          if (e.key !== "Escape") return;
          e.preventDefault();
          props.onClose();
        }}
      >
        <h2 id="first-run-title">{w.title}</h2>
        <p>{w.signer} so the first time it opened, the system said:</p>
        <blockquote className="system-said">
          <strong>{w.said[0]}</strong>
          <span>{w.said[1]}</span>
        </blockquote>
        <p>That is expected, and it is how you got here. {w.past}</p>
        <p>
          The editor updates itself only from the releases on {RELEASES}, and only with a version
          signed with its own key. Updates install without this warning.
        </p>
        <div className="dialog-actions">
          <button type="button" onClick={props.onAbout}>
            Settings › About
          </button>
          {/* biome-ignore lint/a11y/noAutofocus: the way on */}
          <button type="button" className="primary" autoFocus onClick={props.onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
