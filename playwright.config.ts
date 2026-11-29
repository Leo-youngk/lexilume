import fs from "node:fs";
import { defineConfig } from "@playwright/test";

const systemChrome = "/usr/bin/google-chrome";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry",
    launchOptions: fs.existsSync(systemChrome) ? { executablePath: systemChrome } : undefined,
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
