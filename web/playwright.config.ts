import { defineConfig, devices } from "@playwright/test";

// Never the live dashboard (3001) nor the dev server (5173): the suite starts its own Vite.
const PORT: number = Number(process.env.E2E_PORT ?? 5199);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT === 3001 || PORT === 5173) {
  throw new Error(`E2E_PORT ${process.env.E2E_PORT} would collide with the live dashboard or dev server.`);
}
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  reporter: [["list"]],
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.002 },
  },
  use: {
    baseURL: BASE_URL,
    // Fixed so times and numbers render the same on every machine.
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx vite --config e2e/vite.e2e.config.ts --port ${PORT} --strictPort`,
    cwd: import.meta.dirname,
    reuseExistingServer: false,
    // No url or port: Playwright would probe it with a GET before starting anything. Vite's own
    // "Local" line is the readiness signal instead.
    wait: { stdout: new RegExp(`Local:\\s+http://127\\.0\\.0\\.1:${PORT}`) },
  },
});
