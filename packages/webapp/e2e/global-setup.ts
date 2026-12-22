/** Initialize, verify, and clean up this Playwright run's private fixture. */
import { cleanupE2EFixture, getE2EDataDir, initializeE2EFixture, resetWorktreeData, verifyE2EFixtureFunctionality } from "./setup.js";

const BACKEND_PORT = process.env.E2E_BACKEND_PORT ?? "5001";
const BACKEND_URL = process.env.E2E_BACKEND_URL ?? `http://localhost:${BACKEND_PORT}`;

async function waitForBackend(maxAttempts = 50): Promise<void> {
  const url = `${BACKEND_URL}/api/health`;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        const body = (await response.json()) as { tracker?: string };
        if (body.tracker === "initialized") return;
        throw new Error(`E2E health reports tracker=${body.tracker}; expected initialized at E2E_DATA_DIR.`);
      }
    } catch { /* server not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`E2E backend at ${url} did not become healthy within ${maxAttempts} attempts.`);
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  initializeE2EFixture();
  try {
    await verifyE2EFixtureFunctionality();
    resetWorktreeData();
    await waitForBackend();
    const expected = getE2EDataDir();
    const response = await fetch(`${BACKEND_URL}/api/status`);
    if (!response.ok) throw new Error(`E2E isolation guard: /api/status returned HTTP ${response.status}.`);
    const body = (await response.json()) as { agentrackPath?: string };
    if (body.agentrackPath !== expected) {
      throw new Error(`E2E isolation guard failed: backend path "${body.agentrackPath}" != fixture "${expected}".`);
    }
  } catch (error) {
    cleanupE2EFixture();
    throw error;
  }
  return async () => cleanupE2EFixture();
}
