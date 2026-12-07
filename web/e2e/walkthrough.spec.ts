import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { PASSWORD } from "./env";

/** A 16-bit mono WAV of a few seconds of quiet tones (the mock analyzer only needs its length). */
function wav(seconds: number, rate = 16000): Buffer {
  const n = Math.floor(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const f = [261.6, 392, 220, 349.2][Math.floor(i / rate / 2) % 4];
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * f * i) / rate) * 6000), 44 + i * 2);
  }
  return buf;
}

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Drop a song here")).toBeVisible();
}

async function closeEditor(page: Page, phone: boolean) {
  if (phone) await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  else await page.getByTestId("chord-editor").getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("chord-editor")).toBeHidden();
}

test("upload, find chords, play, transpose, edit, export and print", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const title = `Walkthrough ${info.project.name}`;
  await login(page);

  // Upload a song; a single upload opens its page.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(24) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  // Find the chords and watch the progress.
  await page.getByRole("radio", { name: "Fast" }).click();
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("analysis-progress")).toBeVisible();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("key")).toHaveText("Key C");

  // Play: the time moves and the lit beat moves along the grid.
  await page.getByTestId("play").click();
  await expect.poll(async () => Number(await page.locator("[data-now]").getAttribute("data-beat")), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("current-chord")).not.toHaveText("–");
  await page.getByTestId("play").click();

  // Clicking a chord seeks there (and opens the editor).
  await page.locator('[data-beat="0"]').click();
  await expect(page.getByTestId("current-chord")).toHaveText("C");
  await closeEditor(page, phone);

  // Transpose up two semitones: C becomes D everywhere.
  await page.getByRole("button", { name: "Transpose up" }).click();
  await page.getByRole("button", { name: "Transpose up" }).click();
  await expect(page.getByTestId("current-chord")).toHaveText("D");
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: A$/);
  await expect(page.getByTestId("key")).toContainText("Key D (was C)");
  await page.getByRole("button", { name: "Transpose down" }).click();
  await page.getByRole("button", { name: "Transpose down" }).click();
  await expect(page.getByTestId("current-chord")).toHaveText("C");

  // Fix bar 2 (G) to Em, then save.
  await page.locator('[data-beat="4"]').click();
  const editor = page.getByTestId("chord-editor");
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "E", exact: true }).click();
  await editor.getByRole("button", { name: "minor", exact: true }).click();
  await expect(page.locator('[data-beat="4"]')).toHaveAttribute("aria-label", /: Em$/);
  await closeEditor(page, phone);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("You've changed the chords.")).toBeHidden();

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

test("a key change is shown and chords are spelled in the new key", async ({ page }, info) => {
  await login(page);
  const title = `Key change ${info.project.name}`;
  // The mock analyzer steps up from C to D♭ at bar 17 in songs of a minute or more.
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(70) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("radio", { name: "Fast" }).click();
  await page.getByRole("button", { name: "Find chords", exact: true }).click();
  await expect(page.getByTestId("bar-grid")).toBeVisible({ timeout: 30_000 });

  await expect(page.getByTestId("key")).toHaveText("Key C → D♭");
  await expect(page.getByTestId("key-change")).toHaveText("Key change: D♭");
  // Detected as C♯, G♯, A♯m and F♯; written as D♭, A♭, B♭m and G♭.
  await expect(page.locator('[data-beat="64"]')).toHaveAttribute("aria-label", /: D♭$/);
  await expect(page.locator('[data-beat="76"]')).toHaveAttribute("aria-label", /: G♭$/);
  await expect(page.locator('[data-beat="60"]')).toHaveAttribute("aria-label", /: F$/);

  // A bass note can be set by hand: G becomes G/B, then G again. Simple chords (on by default)
  // keeps it but doesn't show it.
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
  await expect(page.getByTestId("key")).toContainText("Key D♭ → D (was C → D♭)");
  await expect(page.getByTestId("key-change")).toHaveText("Key change: D");
});
