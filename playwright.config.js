// Browser tests: the built site is served the way it is deployed (with the CSP of site/public/_headers),
// files go in through the file pickers or a drop, and every downloaded ZIP is checked with scripts/zip-inspect.mjs.
import { defineConfig, devices } from "@playwright/test";

// E2E_SERVER=wrangler runs the same tests against the Workers runtime (`wrangler dev`, local only) instead of
// scripts/serve.mjs, to check that _headers, 404 pages and redirects behave the same once deployed.
const onWorkers = process.env.E2E_SERVER === "wrangler";
const port = onWorkers ? 4176 : 4174;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    acceptDownloads: true,
    timezoneId: "Asia/Seoul",
    locale: "ko-KR"
  },
  webServer: {
    command: onWorkers
      ? `node scripts/build.mjs && npx wrangler dev --ip 127.0.0.1 --port ${port}`
      : "node scripts/build.mjs && node scripts/serve.mjs",
    url: `http://127.0.0.1:${port}/`,
    // INDEXABLE is cleared so the build follows site/site.json, as the tests expect.
    env: { PORT: String(port), INDEXABLE: "", WRANGLER_SEND_METRICS: "false" },
    reuseExistingServer: false
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    // Opt-in: Playwright's Firefox 155 build does not start on macOS 27 ("Could not find profile folder").
    ...(process.env.E2E_FIREFOX ? [{ name: "firefox", use: { ...devices["Desktop Firefox"] } }] : []),
    { name: "mobile-chrome", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
    { name: "mobile-safari", use: { ...devices["iPhone 15"] }, grep: /@mobile/ }
  ]
});
