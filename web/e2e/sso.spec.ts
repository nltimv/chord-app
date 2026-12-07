import { expect, test, type Page } from "@playwright/test";
import { SSO_APP_PORT } from "./env";
import { wav } from "./helpers";

// The single sign-on server, with its stand-in provider (scripts/fake_idp.py).
test.use({ baseURL: `http://127.0.0.1:${SSO_APP_PORT}` });

async function logInAs(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("link", { name: "Log in with Test ID" }).click();
  await expect(page.getByRole("heading", { name: "Fake sign-in (testing only)" })).toBeVisible();
  await page.getByLabel("User name").fill(name);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Drop a song here")).toBeVisible();
}

async function logOut(page: Page) {
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in with Test ID" })).toBeVisible();
}

test("each person logs in with single sign-on and has their own songs", async ({ page }, info) => {
  const alice = `alice-${info.project.name}`;
  const bob = `bob-${info.project.name}`;
  const title = `Alice's song ${info.project.name}`;

  await logInAs(page, alice);
  await expect(page.getByTestId("signed-in-as")).toHaveText(new RegExp(`^${alice}$`, "i"));
  await page.getByTestId("file-input").setInputFiles({ name: `${title}.wav`, mimeType: "audio/wav", buffer: wav(5) });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const songUrl = page.url();
  await page.goto("/");
  await expect(page.getByText(title)).toBeVisible();
  await logOut(page);

  // Bob doesn't see Alice's song, in the library or at its address.
  await logInAs(page, bob);
  await expect(page.getByTestId("signed-in-as")).toHaveText(new RegExp(`^${bob}$`, "i"));
  await expect(page.getByText("No songs yet.")).toBeVisible();
  await page.goto(songUrl);
  await expect(page.getByText("No song with this id.")).toBeVisible();
  await page.goto("/");
  await logOut(page);

  // Back as Alice, her song is still there.
  await logInAs(page, alice);
  await expect(page.getByText(title)).toBeVisible();
  await logOut(page);
});

test("cancelling at the provider says so", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Log in with Test ID" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alert")).toContainText("logging in was cancelled");
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/); // the reason is taken out of the address
  await expect(page.getByRole("link", { name: "Log in with Test ID" })).toBeVisible();
});
