import { defineConfig } from "@playwright/test";
import { createE2EDataDir } from "./e2e/setup.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Playwright configuration for agentrack webapp E2E tests.
 *
 * Playwright always spawns its own backend/frontend with the backend pointed at
 * a unique temp fixture outside the repository. Never reuse an existing server:
 * that could direct mutations at project data. Ports can be overridden with
 * E2E_BACKEND_PORT and E2E_FRONTEND_PORT when defaults are occupied.
 */
const runId = randomUUID();
const e2eDataDir = createE2EDataDir(runId);
// Keep Playwright artifacts (screenshots, traces, output files) in a unique
// sibling temp directory. Playwright may create outputDir before globalSetup.
const outputDir = join(tmpdir(), `agentrack-webapp-e2e-output-${runId}`);
const backendPort = Number(process.env.E2E_BACKEND_PORT ?? "5001");
const frontendPort = Number(process.env.E2E_FRONTEND_PORT ?? "5000");
for (const [name, port] of [["E2E_BACKEND_PORT", backendPort], ["E2E_FRONTEND_PORT", frontendPort]] as const) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a valid TCP port`);
}
if (backendPort === frontendPort) throw new Error("E2E_BACKEND_PORT and E2E_FRONTEND_PORT must be different");
const backendUrl = `http://localhost:${backendPort}`;
process.env.E2E_BACKEND_PORT = String(backendPort);
process.env.E2E_FRONTEND_PORT = String(frontendPort);
process.env.E2E_BACKEND_URL = backendUrl;
const globalSetupPath = fileURLToPath(new URL("./e2e/global-setup.ts", import.meta.url));

export default defineConfig({
  testDir: "./e2e",
  outputDir,
  timeout: 30_000,
  retries: 0,
  globalSetup: globalSetupPath,
  // Serialize all tests through a single worker.
  //
  // The backend persists to this run's isolated temp fixture.
  // and performs unlocked read-modify-write cycles on index.json / issue files.
  // When the phase files ran in parallel (default = half the CPU cores), two
  // specs issuing POST /api/issues at the same moment would race on those
  // writes, intermittently dropping a create and surfacing as a flaky failure
  // in the backend tests that create-then-read-back ("defaults status to
  // 'idea'", "search is case-insensitive"). Running through one worker removes
  // all concurrency against the shared store and makes the suite deterministic.
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://localhost:${frontendPort}`,
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
  webServer: [
    {
      command: "bun run dev:server",
      port: backendPort,
      reuseExistingServer: false,
      timeout: 10_000,
      env: {
        AGENTRACK_CWD: e2eDataDir,
        E2E_DATA_DIR: e2eDataDir,
        PORT: String(backendPort),
        E2E_BACKEND_URL: backendUrl,
        E2E_BACKEND_PORT: String(backendPort),
      },
    },
    {
      command: "cd frontend && bun run dev",
      port: frontendPort,
      reuseExistingServer: false,
      timeout: 10_000,
      env: {
        E2E_DATA_DIR: e2eDataDir,
        E2E_BACKEND_URL: backendUrl,
        API_PORT: String(backendPort),
        VITE_PORT: String(frontendPort),
      },
    },
  ],
});
