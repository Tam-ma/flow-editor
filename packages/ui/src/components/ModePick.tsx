import type { Mode } from "../host.ts";

const MODES: [Mode, string][] = [
  ["system", "As the system"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** Half a disc, a sun or a moon, in the colour of the text. */
const PICTURES: Record<Mode, string> = {
  system: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm0 1.5v9a4.5 4.5 0 0 1 0-9Z",
  light:
    "M8 4.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4ZM7.3.8h1.4v2.4H7.3ZM7.3 12.8h1.4v2.4H7.3ZM.8 7.3h2.4v1.4H.8ZM12.8 7.3h2.4v1.4h-2.4ZM2.4 3.4l1-1 1.7 1.7-1 1ZM10.9 11.9l1-1 1.7 1.7-1 1ZM10.9 4.1l1.7-1.7 1 1-1.7 1.7ZM2.4 12.6l1.7-1.7 1 1-1.7 1.7Z",
  dark: "M6.2 1.8a6.3 6.3 0 1 0 8 8A5.2 5.2 0 0 1 6.2 1.8Z",
};

/** Light, dark, or as the system: a list to pick from, behind its picture. */
export function ModePick(props: { mode: Mode; onMode: (mode: Mode) => void }) {
  const { mode } = props;
  const name = MODES.find(([m]) => m === mode)?.[1];
  return (
    <span className="mode-pick" title={`Colours: ${name?.toLowerCase()}`}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d={PICTURES[mode]} fill="currentColor" fillRule="evenodd" />
      </svg>
      <select
        aria-label="Colours"
        data-testid="mode"
        value={mode}
        onChange={(e) => props.onMode(e.target.value as Mode)}
      >
        {MODES.map(([m, text]) => (
          <option key={m} value={m}>
            {text}
          </option>
        ))}
      </select>
    </span>
  );
}
