import { defineConfig } from "vitest/config";

// Unit tests live in test/. The browser tests in e2e/ run with Playwright instead (npm run e2e).
// Newer versions of Node have a localStorage of their own, which hides happy-dom's and doesn't work without a file: off.
const execArgv = process.allowedNodeEnvironmentFlags.has("--experimental-webstorage") ? ["--no-experimental-webstorage"] : [];
export default defineConfig({ test: { environment: "happy-dom", pool: "forks", poolOptions: { forks: { execArgv } }, testTimeout: 60000, include: ["test/**/*.test.ts"] } });
