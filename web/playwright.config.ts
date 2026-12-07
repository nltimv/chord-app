// End-to-end walkthrough against the real server with the mock analyzer (no models needed).
// Build the web app first (npm run build); the server serves web/dist.
import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PASSWORD, SSO_APP_PORT, SSO_IDP_PORT } from "./e2e/env";

const PORT = Number(process.env.E2E_PORT ?? 8099);
const dataDir = process.env.E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), "chordlark-e2e-"));
// A second server with single sign-on, against a stand-in provider (scripts/fake_idp.py).
const SSO_PORT = SSO_APP_PORT;
const IDP_PORT = SSO_IDP_PORT;
const ssoDataDir = mkdtempSync(join(tmpdir(), "chordlark-e2e-sso-"));
const serve = (port: number) => `uv run --frozen --project .. chordlark serve --port ${port}`;
const common = {
  ANALYZER: "mock",
  MOCK_DELAY_S: "0.4",
  STATIC_DIR: join(import.meta.dirname, "dist"),
  MAX_UPLOAD_MB: "20",
};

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
  webServer: [
    {
      command: process.env.E2E_SERVER_COMMAND ?? serve(PORT),
      url: `http://127.0.0.1:${PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { ...common, APP_PASSWORD: PASSWORD, DATA_DIR: dataDir },
    },
    {
      command: `uv run --frozen --project .. python ../scripts/fake_idp.py --port ${IDP_PORT} --client-id chordlark-e2e --client-secret e2e-secret --redirect-uri http://127.0.0.1:${SSO_PORT}/api/auth/callback`,
      url: `http://127.0.0.1:${IDP_PORT}/.well-known/openid-configuration`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: serve(SSO_PORT),
      url: `http://127.0.0.1:${SSO_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...common,
        DATA_DIR: ssoDataDir,
        AUTH: "oidc",
        OIDC_ISSUER: `http://127.0.0.1:${IDP_PORT}`,
        OIDC_CLIENT_ID: "chordlark-e2e",
        OIDC_CLIENT_SECRET: "e2e-secret",
        OIDC_PROVIDER_NAME: "Test ID",
        OIDC_ALLOWED_EMAILS: "@example.test",
        PUBLIC_URL: `http://127.0.0.1:${SSO_PORT}`,
      },
    },
  ],
});
