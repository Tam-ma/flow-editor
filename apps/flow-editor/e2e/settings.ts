import { expect, type Locator, type Page } from "@playwright/test";

/** The settings: folders, engine and colours. */
export const settingsDialog = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Settings" });

/** Opens the settings, unless they are open. */
export async function openSettings(page: Page): Promise<Locator> {
  const dialog = settingsDialog(page);
  if (!(await dialog.isVisible())) await page.getByRole("button", { name: "Settings" }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Closes the settings with Done. */
export async function closeSettings(page: Page): Promise<void> {
  await settingsDialog(page).getByRole("button", { name: "Done" }).click();
  await expect(settingsDialog(page)).toBeHidden();
}

/** Opens the developer's own folders in the settings, which are closed at first. */
export async function openOwnFolders(page: Page): Promise<Locator> {
  const own = (await openSettings(page)).getByTestId("own-folders");
  if (!(await own.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await own.locator("summary").click();
  }
  return own;
}

/** Changes a folder: the settings close, and the folder picker opens. */
export async function changeFolder(page: Page, which: "flows" | "product"): Promise<void> {
  await (await openOwnFolders(page)).getByTestId(`change-${which}`).click();
}

/** Picks a value of the settings, such as the engine, and closes them. */
export async function pickSetting(page: Page, id: "engine" | "mode", value: string) {
  await (await openSettings(page)).getByTestId(id).selectOption(value);
  await closeSettings(page);
}

/** What the settings say the open flow is checked by the editor's own copy of; "" when nothing. */
export async function ownCopies(page: Page): Promise<string> {
  const own = (await openOwnFolders(page)).getByTestId("own-copies");
  const text = (await own.count()) ? await own.innerText() : "";
  await closeSettings(page);
  return text;
}
