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

/** Play, Chords or Beat. */
async function setMode(page: Page, mode: "Play" | "Chords" | "Beat") {
  const radio = page.getByRole("radiogroup", { name: "Mode" }).getByRole("radio", { name: mode, exact: true });
  await radio.click();
  await expect(radio).toHaveAttribute("aria-checked", "true");
}

/** The ⋯ menu beside Save: Back to detected, the checked mark, and more. */
async function openMenu(page: Page) {
  const menu = page.getByTestId("options-menu");
  if (!(await menu.isVisible())) await page.getByRole("button", { name: "More options" }).click();
  await expect(menu).toBeVisible();
  return menu;
}

/** The dot on Save while there are changes to save. */
const unsaved = (page: Page) => page.locator('[aria-label="(unsaved changes)"]');

async function save(page: Page) {
  await page.getByTestId("edit-bar").getByRole("button", { name: /^Save/ }).click();
  await expect(unsaved(page)).toHaveCount(0);
}

async function songWithKeyChange(page: Page, title: string) {
  // The mock analyzer steps up from C to D♭ at bar 17 in songs of a minute or more.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(70) });
  // A song this long takes a few seconds to prepare (more on a busy machine).
  await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
}

test("upload, find chords, play, transpose, edit, export and print", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Walkthrough ${info.project.name}`;
  await login(page);

  // Upload a song; a single upload opens its page.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  // The chords are found straight away, without a click: watch the progress.
  await expect(page.getByTestId("analysis-progress")).toBeVisible();
  await expect(page.getByTestId("find-chords")).toHaveCount(0);
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("key-mark")).toHaveText(["Key C"]);

  // Play: the time moves and the lit beat moves along the grid.
  await page.getByTestId("play").click();
  await expect.poll(async () => Number(await page.locator("[data-now]").getAttribute("data-beat")), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("current-chord")).not.toHaveText("–");
  await page.getByTestId("play").click();

  // In Play mode, clicking a chord plays from there and does nothing else.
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

  // Fix bar 2 (G) to Em in Chords mode, then save.
  await setMode(page, "Chords");
  await page.locator('[data-beat="4"]').click();
  const editor = page.getByTestId("chord-editor");
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "E", exact: true }).click();
  await editor.getByRole("button", { name: "minor", exact: true }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: Em$/);
  await closeEditor(page, phone);
  await expect(unsaved(page)).toBeVisible();
  await save(page);

  // The edit is kept after a reload; the page opens in Play mode again.
  await page.reload();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: Em$/);
  await expect(page.getByRole("radio", { name: "Play", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect((await openMenu(page)).getByTestId("edited-note")).toHaveText("You're seeing your edited chords.");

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

  // Back to detected (in the ⋯ menu) removes the edit.
  page.once("dialog", (d) => d.accept());
  await (await openMenu(page)).getByRole("button", { name: "Back to detected" }).click();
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
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  expect(await held()).toBe(0);

  await page.getByTestId("play").click();
  await expect.poll(held).toBe(1);
  await page.getByTestId("play").click();
  await expect.poll(held).toBe(0);
});

test("the Sound menu: the song's volume, and the chords and a metronome played along", async ({ page }, info) => {
  // Counts the sounds started on the Web Audio clock: the metronome's clicks are triangle waves,
  // the chords' notes a wave of their own ("custom").
  await page.addInitScript(() => {
    const started: Record<string, number> = {};
    Object.assign(window, { started });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (this: OscillatorNode, ...a: [number?]) {
      started[this.type] = (started[this.type] ?? 0) + 1;
      return start.apply(this, a);
    };
  });
  const started = () => page.evaluate(() => ({ ...(window as unknown as { started: Record<string, number> }).started }));
  const title = `Sound ${info.project.name}`;
  await login(page);
  await expect(page.getByTestId("app-version")).toHaveText(/^Chordlark /);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  const menu = page.getByTestId("sound-menu");
  const open = async () => {
    if (!(await menu.isVisible())) await page.getByRole("button", { name: "Sound", exact: true }).click();
    await expect(menu).toBeVisible();
  };

  // The song's loudness is measured soon after it's added: auto volume then says what it does.
  await expect(async () => {
    await page.reload();
    await open();
    await expect(page.getByTestId("auto-volume-note")).toContainText("This one: turned up", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  // The song plays at full volume; the chords and the metronome are off.
  const song = page.getByRole("slider", { name: "Song volume" });
  const chords = page.getByRole("slider", { name: "Chords volume" });
  const metronome = page.getByRole("slider", { name: "Metronome volume" });
  await expect(song).toHaveValue("100");
  await expect(chords).toHaveValue("0");
  await expect(page.getByTestId("level-chords")).toContainText("Off");
  await song.fill("40");
  await expect(page.getByTestId("level-song")).toContainText("40%");
  await page.getByRole("button", { name: "Mute the song" }).click();
  await expect(song).toHaveValue("0");
  await page.getByRole("button", { name: "Unmute the song" }).click();
  await expect(song).toHaveValue("40"); // back where it was
  await page.getByRole("button", { name: "Turn the chords on" }).click();
  await expect(chords).toHaveValue("70");
  await metronome.fill("50");

  // While the song plays, the chords and the clicks are played along.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.getByTestId("play").click();
  await expect.poll(async () => (await started()).triangle ?? 0, { timeout: 10_000 }).toBeGreaterThan(2);
  await expect.poll(async () => (await started()).custom ?? 0).toBeGreaterThan(3);
  await page.getByTestId("play").click();

  // Remembered in this browser.
  await page.reload();
  await expect(page.getByTestId("bar-grid")).toBeVisible();
  await open();
  await expect(song).toHaveValue("40");
  await expect(chords).toHaveValue("70");
  await expect(metronome).toHaveValue("50");
  await page.getByRole("button", { name: "Turn the metronome off" }).click();
  await expect(metronome).toHaveValue("0");
  await page.getByRole("button", { name: "Turn the chords off" }).click();
});

test("chords change from the chosen beat, move by a beat, and can be typed", async ({ page }, info) => {
  const title = `Keyboard ${info.project.name}`;
  await login(page);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  const beat = (n: number) => page.locator(`[data-beat="${n}"]`);
  const editor = page.getByTestId("chord-editor");

  // In Play mode, clicking and typing change nothing.
  await beat(6).click();
  await page.keyboard.press("d");
  await expect(editor).toBeHidden();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);

  // In Chords mode a chord changes from the chosen beat on: bar 2 is G, then D from beat 3.
  await setMode(page, "Chords");
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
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

  // Back in Play mode, clicking plays again; the changes wait to be saved.
  await setMode(page, "Play");
  await beat(4).click();
  await expect(editor).toBeHidden();
  await expect(unsaved(page)).toBeVisible();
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
  await setMode(page, "Chords");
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

  // Keys are only labels in Play mode.
  await expect(page.getByRole("button", { name: /^Key / })).toHaveCount(0);
  await setMode(page, "Chords");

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

  // D♭ major can be written as C♯ major: the key and its chords with sharps, and back.
  const written = editor.getByRole("radiogroup", { name: "Written as" });
  await expect(written.getByRole("radio", { name: "D♭ major" })).toHaveAttribute("aria-checked", "true");
  await written.getByRole("radio", { name: "C♯ major" }).click();
  await expect(editor).toContainText("C♯ major");
  await expect(marks).toHaveText(["Key C", "Key C♯"]);
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);
  await expect(beat(68)).toHaveAttribute("aria-label", /: G♯$/);
  await written.getByRole("radio", { name: "D♭ major" }).click();
  await expect(marks).toHaveText(["Key C", "Key D♭"]);
  await expect(beat(68)).toHaveAttribute("aria-label", /: A♭$/);

  // It's really E minor: chords from bar 17 are spelled in E minor.
  await editor.getByRole("group", { name: "Key note" }).getByRole("button", { name: "E", exact: true }).click();
  await editor.getByRole("radio", { name: "Minor" }).click();
  await expect(marks).toHaveText(["Key C", "Key Em"]);
  await expect(editor).toContainText("E minor");
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);
  await expect(beat(76)).toHaveAttribute("aria-label", /: F♯$/);
  await expect(editor.getByRole("radiogroup", { name: "Written as" })).toHaveCount(0); // one name only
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
  await save(page);
  await page.reload();
  await expect(marks).toHaveText(["Key C", "Key F", "Key Em"]);
  await expect(beat(64)).toHaveAttribute("aria-label", /: C♯$/);

  // Marked as checked (for `chordlark eval --library`), it stays so; going back to the detected
  // chords removes the mark.
  // The mark and Back to detected are in the ⋯ menu.
  const checked = page.getByRole("switch", { name: "I've checked every chord" });
  await openMenu(page);
  await expect(checked).toHaveAttribute("aria-checked", "false");
  await checked.click();
  await expect(checked).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await openMenu(page);
  await expect(checked).toHaveAttribute("aria-checked", "true");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Back to detected" }).click();
  await expect(marks).toHaveText(["Key C", "Key D♭"]);
  await openMenu(page);
  await expect(checked).toHaveAttribute("aria-checked", "false");
});

test("one chord can be set for a stretch of beats", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Stretch ${info.project.name}`;
  await login(page);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  const beat = (n: number) => page.locator(`[data-beat="${n}"]`);
  const editor = page.getByTestId("chord-editor");
  await setMode(page, "Chords");

  // Bars 2 and 3 (G, Am): shift-click the last beat; on a phone, Select to… and tap it.
  await beat(4).click();
  if (phone) {
    await editor.getByRole("button", { name: "Select to…" }).click();
    await expect(page.getByTestId("select-to")).toContainText("Tap the last beat of the stretch.");
    await expect(editor).toBeHidden();
    await beat(11).click();
    await expect(page.getByTestId("select-to")).toBeHidden();
  } else {
    await beat(11).click({ modifiers: ["Shift"] });
  }
  await expect(beat(4)).toHaveAttribute("data-selected", "true");
  await expect(beat(11)).toHaveAttribute("data-selected", "true");
  await expect(beat(12)).not.toHaveAttribute("data-selected", "true");
  await expect(editor.getByTestId("chord-place")).toContainText("Bars 2–3");
  await expect(editor.getByTestId("stretch-note")).toContainText("One chord for these 2 bars.");

  // D for both bars; bar 4 keeps its F.
  await editor.getByRole("button", { name: "D", exact: true }).click();
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: D");
  await expect(beat(8)).toHaveAttribute("aria-label", "Bar 3, beat 1: D");
  await expect(beat(12)).toHaveAttribute("aria-label", "Bar 4, beat 1: F");

  // Typed and Enter: set, and on to the next two bars.
  await page.keyboard.type("em");
  await page.keyboard.press("Enter");
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: Em");
  await expect(beat(12)).toHaveAttribute("data-selected", "true");
  await expect(beat(19)).toHaveAttribute("data-selected", "true");
  await expect(beat(20)).not.toHaveAttribute("data-selected", "true");

  // Undo and redo bring the chords back, and the selection with them. On a phone they're in the
  // sheet too, which covers the row above the grid.
  const buttons = phone ? page.getByRole("dialog") : page.getByTestId("edit-bar");
  await buttons.getByRole("button", { name: "Undo" }).click();
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: D");
  await expect(beat(4)).toHaveAttribute("data-selected", "true");
  await buttons.getByRole("button", { name: "Undo" }).click();
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: G");
  await buttons.getByRole("button", { name: "Redo" }).click();
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: D");

  // A bar number selects the bar.
  if (phone) await closeEditor(page, phone);
  await page.getByRole("button", { name: "Select bar 5", exact: true }).click();
  await expect(beat(16)).toHaveAttribute("data-selected", "true");
  await expect(beat(19)).toHaveAttribute("data-selected", "true");
  await expect(editor.getByTestId("stretch-note")).toContainText("One chord for this bar.");
});

test("Beat mode fixes the beat on a stretch, and the chords are found again on it", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Beat fix ${info.project.name}`;
  await login(page);
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  const grid = page.getByTestId("bar-grid");
  const beat = (n: number) => page.locator(`[data-beat="${n}"]`);
  const beats = grid.locator("[data-beat]");
  const bar = (n: number) => page.getByRole("button", { name: `Select bar ${n}`, exact: true });
  const panel = page.getByTestId("beat-panel");
  const dock = page.getByTestId("beat-dock");
  // What is selected: in the panel beside the grid, or in the bar at the bottom of a phone.
  const place = page.getByTestId(phone ? "dock-place" : "beat-place");
  // Twice, Half and Even out: in the panel, or in the bar at the bottom of a phone.
  const quick = (name: string) => (phone ? dock : panel).getByRole("button", { name, exact: true });
  // The other fixes: in the panel, or under More on a phone.
  const more = async () => {
    if (phone) await dock.getByRole("button", { name: "More", exact: true }).click();
    await expect(panel).toBeVisible();
  };
  const closeMore = async () => {
    if (!phone) return;
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await expect(panel).toBeHidden();
  };
  const undo = page.getByRole("button", { name: "Undo" });
  const redo = page.getByRole("button", { name: "Redo" });
  const uneven = grid.locator('[aria-label$="(uneven)"]');
  const found = await beats.count();
  const meta = page.getByText(/^0:24 · /);
  await expect(meta).toHaveText("0:24 · 120 BPM · 4/4 · A = 440 Hz");

  // Beat mode: the tempo line instead of the display settings, and nothing selected yet.
  await setMode(page, "Beat");
  await expect(page.getByTestId("tempo-strip")).toBeVisible();
  await expect(page.getByTestId("controls")).toBeHidden();
  if (phone) await expect(dock).toContainText("Tap a beat to select it.");
  else await expect(page.getByTestId("edit-help")).toBeVisible();

  // Bars 2–3: a bar number, then shift-click the next (on a phone: Select to…, then tap it).
  await bar(2).click();
  await expect(place).toHaveText("Bar 2 · 4 beats");
  if (phone) {
    await dock.getByRole("button", { name: "Select to…" }).click();
    await expect(page.getByTestId("select-to")).toBeVisible();
    await bar(3).click();
  } else {
    await bar(3).click({ modifiers: ["Shift"] });
  }
  await expect(place).toHaveText("Bars 2–3 · 8 beats");

  // Found at half the speed there: twice as many beats in just those bars (D on a keyboard).
  // The bars keep four beats each, so there are two more; the chords stay where they were in time.
  if (phone) await quick("Twice as many beats").click();
  else await page.keyboard.press("d");
  await expect(beats).toHaveCount(found + 8);
  await expect(place).toHaveText("Bars 2–5 · 16 beats");
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: G");
  await expect(beat(12)).toHaveAttribute("aria-label", "Bar 4, beat 1: Am");
  await expect(beat(20)).toHaveAttribute("aria-label", "Bar 6, beat 1: F");
  await expect(meta).toHaveText("0:24 · 120 BPM · 4/4 · A = 440 Hz");
  if (!phone) {
    await expect(page.getByTestId("beat-tempo")).toHaveText("About 240 BPM: the song is at 120");
    await expect(page.getByTestId("beat-hint")).toContainText("twice the song's tempo");
  }

  // Undo and redo take the selection with them.
  await undo.click();
  await expect(beats).toHaveCount(found);
  await expect(place).toHaveText("Bars 2–3 · 8 beats");
  await redo.click();
  await expect(beats).toHaveCount(found + 8);
  await expect(place).toHaveText("Bars 2–5 · 16 beats");

  // Half as many beats undoes it (H on a keyboard).
  if (phone) await quick("Half as many beats").click();
  else await page.keyboard.press("h");
  await expect(beats).toHaveCount(found);
  await expect(beat(8)).toHaveAttribute("aria-label", "Bar 3, beat 1: Am");
  await expect(place).toHaveText("Bars 2–3 · 8 beats");

  // A beat that wobbles: bar 3's second beat, moved a little later twice, is uneven and striped.
  await expect(uneven).toHaveCount(0);
  await beat(9).click();
  await expect(place).toHaveText("Bar 3, beat 2");
  await more();
  await panel.getByRole("button", { name: "Move this beat a little later" }).click();
  await panel.getByRole("button", { name: "Move this beat a little later" }).click();
  await closeMore();
  await expect(beat(9)).toHaveAttribute("aria-label", /\(uneven\)$/);

  // Even out bar 3: its first beat and the next bar's first beat stay, the beats between are
  // spaced evenly.
  await bar(3).click();
  if (!phone) await expect(page.getByTestId("beat-hint")).toContainText("beats here are uneven");
  await quick("Even out").click();
  await expect(uneven).toHaveCount(0);
  await expect(beats).toHaveCount(found);

  // Or at a set tempo, from its first beat: bar 3 at 60 BPM has two beats, a second apart (under
  // More on a phone).
  await more();
  await panel.getByRole("radio", { name: "Tempo", exact: true }).click();
  await panel.getByTestId("even-bpm").fill("60");
  await expect(panel.getByTestId("even-result")).toHaveText("2 beats at 60 BPM, from the first selected beat");
  await panel.getByRole("button", { name: "Even out", exact: true }).click();
  await expect(beats).toHaveCount(found - 2);
  await panel.getByRole("radio", { name: "Beats", exact: true }).click();
  await closeMore();
  await undo.click();
  await expect(beats).toHaveCount(found);

  // A beat found where there is none is removed: its bar gets three beats; one added back.
  await beat(5).click();
  await more();
  await panel.getByRole("button", { name: "Remove this beat" }).click();
  await expect(beats).toHaveCount(found - 1);
  await expect(beat(7)).toHaveAttribute("aria-label", "Bar 3, beat 1: Am");
  await expect(beat(5)).toHaveAttribute("data-selected", "true");
  await panel.getByRole("button", { name: "Add a beat after it" }).click();
  await expect(beats).toHaveCount(found);
  await expect(beat(8)).toHaveAttribute("aria-label", "Bar 3, beat 1: Am");
  await closeMore();
  await undo.click();
  await undo.click();

  // Three beats to a bar in the whole song (Ctrl/⌘+A, or Whole song under More): the chords stay
  // where they were in time.
  if (phone) {
    await more();
    await panel.getByRole("button", { name: "Whole song", exact: true }).click();
  } else {
    await page.keyboard.press("ControlOrMeta+a");
  }
  await expect(page.getByTestId("beat-place")).toHaveText(`Whole song · ${found} beats`);
  await panel.getByRole("button", { name: "Fewer beats per bar" }).click();
  await expect(meta).toHaveText("0:24 · 120 BPM · 3/4 · A = 440 Hz");
  await expect(beat(3)).toHaveAttribute("aria-label", /^Bar 2, beat 1\b/);
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 2: G");
  await closeMore();
  await undo.click();
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 1: G");

  // The bar lines are a beat off from bar 2: a bar starts on its third beat from there.
  await beat(2).click();
  await more();
  await panel.getByRole("button", { name: "A bar starts here" }).click();
  await expect(beat(2)).toHaveAttribute("aria-label", /^Bar 2, beat 1\b/);
  await expect(beat(6)).toHaveAttribute("aria-label", /^Bar 3, beat 1\b/);
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 3: G");
  await closeMore();

  // The metronome, to hear whether they're right (in the ⋯ menu on a phone): the same one as in
  // the Sound menu.
  if (phone) await openMenu(page);
  const metronome = page.getByRole("switch", { name: "Metronome" });
  await metronome.click();
  await expect(metronome).toHaveAttribute("aria-checked", "true");
  await metronome.click();
  await expect(metronome).toHaveAttribute("aria-checked", "false");

  // Find the chords on these beats (in the ⋯ menu on a phone): the changes are saved first, then
  // each bar gets its chord from the mock analyzer.
  if (phone) await openMenu(page);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Find chords on these beats" }).click();
  await expect(unsaved(page)).toHaveCount(0);
  const banner = page.getByTestId("found-on-your-beats");
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(beat(4)).toHaveAttribute("aria-label", "Bar 2, beat 3: G");
  page.once("dialog", (d) => d.accept());
  await banner.getByRole("button", { name: "Show the new chords" }).click();
  await expect(banner).toBeHidden();
  await expect(beat(2)).toHaveAttribute("aria-label", "Bar 2, beat 1: G");
  await expect(beat(6)).toHaveAttribute("aria-label", "Bar 3, beat 1: Am");
  await expect(beats).toHaveCount(found);

  // These are now the chords as found: the beats are as they were set, and nothing is left to find.
  if (phone) await openMenu(page);
  await expect(page.getByRole("button", { name: "Find chords on these beats" })).toHaveCount(0);
  await page.reload();
  await expect(beat(2)).toHaveAttribute("aria-label", "Bar 2, beat 1: G");
});

test("a recording not tuned to A = 440 Hz says so", async ({ page }, info) => {
  await login(page);
  const meta = page.getByText(/^0:24 · /);
  const note = page.getByTestId("tuning-note");

  // Tuned to A = 432 Hz: the tuning is shown, with what to set a tuner to.
  const flat = `Tuned flat ${info.project.name}`;
  await page.getByTestId("file-input").setInputFiles({ name: `${flat}.wav`, mimeType: "audio/wav", buffer: wav(24, 16000, 432) });
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  await expect(meta).toHaveText("0:24 · 120 BPM · 4/4 · A = 432 Hz");
  await expect(note).toHaveText(
    "This recording is tuned 32 cents flat: A = 432 Hz instead of 440 Hz. To play along, set your tuner to 432 Hz.");

  // Exports say so, and the library shows it.
  await page.getByText("Export ▾").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: /Plain text/ }).click(),
  ]);
  expect(readFileSync((await download.path())!, "utf8")).toContain("· tuned to A = 432 Hz");
  await page.getByRole("link", { name: "← All songs" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: flat })).toContainText("A = 432 Hz");

  // At A = 440 Hz, only the frequency is shown.
  await page.getByTestId("file-input").setInputFiles({ name: `In tune ${info.project.name}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  await expect(meta).toHaveText("0:24 · 120 BPM · 4/4 · A = 440 Hz");
  await expect(note).toHaveCount(0);
});
