import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { PASSWORD } from "./env";
import { wav } from "./helpers";

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Drop a song here")).toBeVisible();
}

async function closeEditor(page: Page, phone: boolean, which = "chord-editor") {
  if (phone) await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  else await page.getByTestId(which).getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId(which)).toBeHidden();
}

async function editMode(page: Page, on = true) {
  const toggle = page.getByRole("switch", { name: "Edit mode" });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

async function songWithKeyChange(page: Page, title: string) {
  // The mock analyzer steps up from C to D♭ at bar 17 in songs of a minute or more.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(70) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
}

test("upload, find chords, play, transpose, edit, export and print", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Walkthrough ${info.project.name}`;
  await login(page);

  // Upload a song; a single upload opens its page.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  // Find the chords (there is one level, no choice to make) and watch the progress.
  await expect(page.getByText(/^This song takes/)).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("analysis-progress")).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("key-mark")).toHaveText(["Key C"]);

  // Play: the time moves and the lit beat moves along the grid.
  await page.getByTestId("play").click();
  await expect.poll(async () => Number(await page.locator("[data-now]").getAttribute("data-beat")), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("current-chord")).not.toHaveText("–");
  await page.getByTestId("play").click();

  // Clicking a chord plays from there; outside Edit mode, nothing else.
  await page.locator('[data-beat="0"]').click();
  await expect(page.getByTestId("current-chord")).toHaveText("C");
  await expect(page.getByTestId("chord-editor")).toBeHidden();

  // Transpose up two semitones: C becomes D everywhere.
  await page.getByRole("button", { name: "Transpose up" }).click();
  await page.getByRole("button", { name: "Transpose up" }).click();
  await expect(page.getByTestId("current-chord")).toHaveText("D");
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: A$/);
  await expect(page.getByTestId("key-mark")).toHaveText(["Key D"]);
  await page.getByRole("button", { name: "Transpose down" }).click();
  await page.getByRole("button", { name: "Transpose down" }).click();
  await expect(page.getByTestId("current-chord")).toHaveText("C");

  // Fix bar 2 (G) to Em, then save.
  await editMode(page);
  await page.locator('[data-beat="4"]').click();
  const editor = page.getByTestId("chord-editor");
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "E", exact: true }).click();
  await editor.getByRole("button", { name: "minor", exact: true }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: Em$/);
  await closeEditor(page, phone);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("You have unsaved changes.")).toBeHidden();

  // The edit is kept after a reload.
  await page.reload();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: Em$/);
  await expect(page.getByText("You're seeing your edited chords.")).toBeVisible();

  // Export a ChordPro chart: it has the edited chord.
  await page.getByText("Export ▾").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: /ChordPro chart/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${title}.cho`);
  const chart = readFileSync((await download.path())!, "utf8");
  expect(chart).toContain(`{title: ${title}}`);
  expect(chart).toContain("| C . . . | Em . . . | Am . . . | F . . . |");

  // The print view hides the controls and shows the plain chart.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("controls")).toBeHidden();
  await expect(page.getByTestId("play")).toBeHidden();
  await expect(page.getByText("Chords detected automatically by Chordlark. Some may be wrong.")).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  // Back to detected removes the edit.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Back to detected" }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: G$/);

  // No sideways page scroll on any screen size.
  const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
});

test("library search, rename and delete", async ({ page }, info) => {
  await login(page);
  const name = `Library ${info.project.name}`;
  await page.getByTestId("file-input").setInputFiles({ name: `${name}.wav`, mimeType: "audio/wav", buffer: wav(3) });
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("link", { name: "← All songs" }).click();

  await page.getByLabel("Search songs").fill(name);
  const row = page.getByRole("listitem").filter({ hasText: name });
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: `Rename ${name}` }).click();
  await page.getByLabel("Song title").fill(`${name} renamed`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: `${name} renamed` })).toBeVisible();

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: `Delete ${name} renamed` }).click();
  await expect(page.getByRole("link", { name: `${name} renamed` })).toBeHidden();
});

test("changes still work after the browser forgets the safety cookie", async ({ page, context }, info) => {
  await login(page);
  // What a browser restart does: cookies without an expiry go, the 30-day login stays.
  await context.clearCookies({ name: "chordlark_csrf" });
  await page.reload();
  const name = `Restart ${info.project.name}`;
  await page.getByTestId("file-input").setInputFiles({ name: `${name}.wav`, mimeType: "audio/wav", buffer: wav(3) });
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("blocked for your safety")).toHaveCount(0);
});

test("the screen stays on while a song plays", async ({ page }, info) => {
  // Stands in for the browser's Screen Wake Lock, to count the locks held.
  await page.addInitScript(() => {
    const w = { held: 0 };
    Object.assign(window, { wake: w });
    const wakeLock = {
      request: async () => {
        w.held++;
        let released = false;
        return {
          get released() { return released; },
          addEventListener() {},
          release: async () => {
            if (!released) w.held--;
            released = true;
          },
        };
      },
    };
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: wakeLock });
  });
  const held = () => page.evaluate(() => (window as unknown as { wake: { held: number } }).wake.held);
  const title = `Awake ${info.project.name}`;
  await login(page);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  expect(await held()).toBe(0);

  await page.getByTestId("play").click();
  await expect.poll(held).toBe(1);
  await page.getByTestId("play").click();
  await expect.poll(held).toBe(0);
});

test("chords change from the chosen beat, move by a beat, and can be typed", async ({ page }, info) => {
  const title = `Keyboard ${info.project.name}`;
  await login(page);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  const beat = (n: number) => page.locator(`[data-beat="${n}"]`);
  const editor = page.getByTestId("chord-editor");

  // Outside Edit mode, clicking and typing change nothing.
  await beat(6).click();
  await page.keyboard.press("d");
  await expect(editor).toBeHidden();
  await expect(page.getByTestId("edit-bar")).toBeHidden();

  // In Edit mode a chord changes from the chosen beat on: bar 2 is G, then D from beat 3.
  await editMode(page);
  await expect(page.getByTestId("edit-bar")).toBeVisible();
  await beat(6).click();
  await expect(editor.getByTestId("chord-place")).toContainText("From bar 2, beat 3");
  await editor.getByRole("button", { name: "D", exact: true }).click();
  await expect(beat(4)).toHaveAttribute("aria-label", /: G$/);
  await expect(beat(6)).toHaveAttribute("aria-label", /: D$/);

  // Move where D starts: [ and ] by a beat, and the buttons.
  await page.keyboard.press("[");
  await expect(beat(5)).toHaveAttribute("aria-label", /: D$/);
  await page.keyboard.press("]");
  await page.keyboard.press("]");
  await expect(beat(7)).toHaveAttribute("aria-label", /: D$/);
  await expect(beat(6)).toHaveAttribute("aria-label", "Bar 2, beat 3");
  await editor.getByRole("button", { name: "Start this chord one beat earlier" }).click();
  await expect(beat(6)).toHaveAttribute("aria-label", /: D$/);

  // → goes on a beat at a time; typing a chord and Enter sets it and chooses the next chord.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(beat(8)).toHaveAttribute("data-selected", "true");
  await page.keyboard.type("f#m");
  await page.keyboard.press("Enter");
  await expect(beat(8)).toHaveAttribute("aria-label", /: F♯m$/);
  await expect(beat(12)).toHaveAttribute("data-selected", "true");

  // Delete joins the chosen chord to the one before it; Ctrl/⌘+Z undoes that.
  await page.keyboard.press("Delete");
  await expect(beat(12)).toHaveAttribute("aria-label", /: F♯m$/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(beat(12)).toHaveAttribute("aria-label", /: F$/);

  // Enter retypes the chosen chord; a chord Chordlark doesn't know says so.
  await page.keyboard.press("Enter");
  const box = editor.getByLabel("Type a chord");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("F");
  await page.keyboard.type("C9");
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toContainText("doesn't know “C9”");
  await expect(beat(12)).toHaveAttribute("aria-label", /: F$/);

  // Escape leaves the box, then closes the editor.
  await page.keyboard.press("Escape");
  await expect(box).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();

  // Turning Edit mode off: clicking plays again, the changes wait to be saved.
  await editMode(page, false);
  await beat(4).click();
  await expect(editor).toBeHidden();
  await expect(page.getByText("You have unsaved changes.")).toBeVisible();
  await expect(page.getByTestId("edit-bar")).toBeHidden();
});

test("a key change is shown and chords are spelled in the new key", async ({ page }, info) => {
  await login(page);
  await songWithKeyChange(page, `Key change ${info.project.name}`);

  // Each key is shown above the bar it starts in: the first key too.
  await expect(page.getByTestId("key-mark")).toHaveText(["Key C", "Key D♭"]);
  await expect(page.locator('[data-bar="0"]').getByTestId("key-mark")).toHaveText("Key C");
  await expect(page.locator('[data-bar="16"]').getByTestId("key-mark")).toHaveText("Key D♭");
  // Detected as C♯, G♯, A♯m and F♯; written as D♭, A♭, B♭m and G♭.
  await expect(page.locator('[data-beat="64"]')).toHaveAttribute("aria-label", /: D♭$/);
  await expect(page.locator('[data-beat="76"]')).toHaveAttribute("aria-label", /: G♭$/);
  await expect(page.locator('[data-beat="60"]')).toHaveAttribute("aria-label", /: F$/);

  // A bass note can be set by hand: G becomes G/B, then G again. Simple chords (on by default)
  // keeps it but doesn't show it.
  await editMode(page);
  await page.locator('[data-beat="4"]').click();
  const editor = page.getByTestId("chord-editor");
  await editor.getByRole("button", { name: "Bass B", exact: true }).click();
  await expect(editor.getByTestId("bass-hidden")).toBeVisible();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: G$/);
  await closeEditor(page, info.project.name === "phone");
  await page.getByRole("switch", { name: "Simple chords" }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: G\/B$/);
  await page.locator('[data-beat="4"]').click();
  await expect(editor.getByTestId("bass-hidden")).toBeHidden();
  await editor.getByRole("button", { name: "Root", exact: true }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: G$/);
  await closeEditor(page, info.project.name === "phone");

  // Transposing moves both keys.
  await page.getByRole("button", { name: "Transpose up" }).click();
  await expect(page.getByTestId("key-mark")).toHaveText(["Key D♭", "Key D"]);

  // The timeline shows the keys too.
  await page.getByRole("radio", { name: "Timeline" }).click();
  await expect(page.getByTestId("timeline").getByTestId("key-mark")).toHaveText(["Key D♭", "Key D"]);
});

test("keys can be changed, moved, added and removed", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Key edit ${info.project.name}`;
  await login(page);
  await songWithKeyChange(page, title);
  const marks = page.getByTestId("key-mark");
  const editor = page.getByTestId("key-editor");
  const beat = (n: number) => page.locator(`[data-beat="${n}"]`);

  // Keys are only labels outside Edit mode.
  await expect(page.getByRole("button", { name: /^Key / })).toHaveCount(0);
  await editMode(page);

  // The key change into D♭ moves a bar later and back: bar 17's C♯ is spelled in the key it's in.
  await marks.nth(1).click();
  await expect(editor).toContainText("D♭ major");
  await expect(editor).toContainText("From bar 17");
  await editor.getByRole("button", { name: "Move the key change 1 bar later" }).click();
  await expect(editor).toContainText("From bar 18");
  await expect(page.locator('[data-bar="17"]').getByTestId("key-mark")).toHaveText("Key D♭");
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);
  await expect(beat(68)).toHaveAttribute("aria-label", /: A♭$/);
  await editor.getByRole("button", { name: "Move the key change 1 bar earlier" }).click();
  await expect(beat(64)).toHaveAttribute("aria-label", /: D♭$/);

  // It's really E minor: chords from bar 17 are spelled in E minor.
  await editor.getByRole("group", { name: "Key note" }).getByRole("button", { name: "E", exact: true }).click();
  await editor.getByRole("radio", { name: "Minor" }).click();
  await expect(marks).toHaveText(["Key C", "Key Em"]);
  await expect(editor).toContainText("E minor");
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);
  await expect(beat(76)).toHaveAttribute("aria-label", /: F♯$/);
  await closeEditor(page, phone, "key-editor");

  // The first key starts the song: it can be changed, not moved or removed.
  await marks.first().click();
  await expect(editor).toContainText("From the start");
  await expect(editor.getByRole("button", { name: "Remove key change" })).toHaveCount(0);
  await expect(editor.getByRole("group", { name: "Move the key change" })).toHaveCount(0);
  await closeEditor(page, phone, "key-editor");

  // Add a key change at bar 9 from the chord editor, then pick its key.
  await beat(32).click();
  await page.getByTestId("chord-editor").getByRole("button", { name: "New key from here" }).click();
  await expect(page.getByTestId("chord-editor")).toBeHidden();
  await expect(editor).toContainText("From bar 9");
  await expect(marks).toHaveText(["Key C", "Key C", "Key Em"]);
  await editor.getByRole("group", { name: "Key note" }).getByRole("button", { name: "F", exact: true }).click();
  await expect(marks).toHaveText(["Key C", "Key F", "Key Em"]);

  // Remove it, then undo that.
  await editor.getByRole("button", { name: "Remove key change" }).click();
  await expect(editor).toBeHidden();
  await expect(marks).toHaveText(["Key C", "Key Em"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(marks).toHaveText(["Key C", "Key F", "Key Em"]);

  // Saved keys are kept.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("You have unsaved changes.")).toBeHidden();
  await page.reload();
  await expect(marks).toHaveText(["Key C", "Key F", "Key Em"]);
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);

  // Marked as checked (for `chordlark eval --library`), it stays so; going back to the detected
  // chords removes the mark.
  const checked = page.getByRole("switch", { name: "I've checked every chord" });
  await expect(checked).toHaveAttribute("aria-checked", "false");
  await checked.click();
  await expect(checked).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(checked).toHaveAttribute("aria-checked", "true");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Back to detected" }).click();
  await expect(marks).toHaveText(["Key C", "Key D♭"]);
  await expect(checked).toHaveAttribute("aria-checked", "false");
});
