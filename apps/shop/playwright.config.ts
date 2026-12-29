import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PORT ?? 3000);
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: "tests",
  workers: 1,
  forbidOnly: ci,
  retries: ci ? 2 : 0,
  timeout: 15_000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 5_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm start",
    url: `http://127.0.0.1:${port}/health`,
    reuseExistingServer: !ci,
    stdout: "pipe",
  },
});
