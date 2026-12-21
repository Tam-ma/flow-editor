import { fireEvent, screen, within } from "@testing-library/react";

const named = { name: "Settings" };

/** Does `act` in the settings, opened for it and closed after, as a person would. */
export function inSettings<T>(act: (dialog: HTMLElement) => T): T {
  if (!screen.queryByRole("dialog", named)) fireEvent.click(screen.getByRole("button", named));
  const dialog = screen.getByRole("dialog", named);
  const out = act(dialog);
  const done = within(dialog).queryByRole("button", { name: "Done" });
  if (done) fireEvent.click(done);
  return out;
}

/** Clicks a button of the settings, such as the one that changes a folder. */
export const clickSetting = (id: string): void =>
  inSettings((d) => {
    fireEvent.click(within(d).getByTestId(id));
  });

/** Picks a value in a list of the settings: the engine, the colours. */
export const pickSetting = (id: string, value: string): void =>
  inSettings((d) => {
    fireEvent.change(within(d).getByTestId(id), { target: { value } });
  });

/** What a list of the settings shows. */
export const settingValue = (id: string): string =>
  inSettings((d) => (within(d).getByTestId(id) as HTMLSelectElement).value);

/** The text of a part of the settings, such as a folder's path. */
export const settingText = (id: string): string =>
  inSettings((d) => within(d).getByTestId(id).textContent ?? "");
