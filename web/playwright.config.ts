// End-to-end walkthrough against the real server with the mock analyzer (no models needed).
// Build the web app first (npm run build); the server serves web/dist.
import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PASSWORD } from "./e2e/env";

const PORT = Number(process.env.E2E_PORT ?? 8099);
const dataDir = process.env.E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), "chordlark-e2e-"));

export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: process.env.E2E_SERVER_COMMAND ?? `uv run --frozen --project .. chordlark serve --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ANALYZER: "mock",
      MOCK_DELAY_S: "0.4",
      APP_PASSWORD: PASSWORD,
      DATA_DIR: dataDir,
      STATIC_DIR: join(import.meta.dirname, "dist"),
      MAX_UPLOAD_MB: "20",
    },
  },
});
