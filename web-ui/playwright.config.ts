import { defineConfig, devices } from '@playwright/test';

/**
 * calls.spec.ts needs a real coturn container and has its own config (playwright.calls.config.ts): never part of this one.
 * E2E_NO_PERF=1 also skips the CPU-throttled perf budget spec (timing-sensitive; run it on an otherwise idle machine).
 *
 * e2e against a REAL stack: the Go server with the built SPA embedded + a throwaway postgres:17-alpine container
 * (started in globalSetup on a random loopback port, removed in teardown; no volumes). Every test gets its own database and server process.
 */
const ignore = (...extra: RegExp[]): RegExp[] => [/calls\.spec\.ts/, ...(process.env.E2E_NO_PERF ? [/perf\.spec\.ts/] : []), ...extra];

export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.spec\.ts/,
  globalSetup: './e2e/globalSetup.ts',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  reporter: [['list']],
  use: { locale: 'en-US', trace: 'retain-on-failure' },
  projects: [
    // opt-in (E2E_FIREFOX=1, needs `npx playwright install firefox`): voice only, with a synthetic microphone (e2e/syntheticMedia.ts)
    ...(process.env.E2E_FIREFOX ? [{ name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /media-voice\.spec\.ts/ }] : []),
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } }, testIgnore: ignore(/mobile\.spec\.ts/) },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: ignore(/(mobile|perf)\.spec\.ts/) },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /(mobile|scenario1|screens|avatar|ui-fixes|date-float|appver|composer-menu|cards|colors|profile-bg)\.spec\.ts/ },
    { name: 'mobile-webkit', use: { ...devices['iPhone 14'] }, testMatch: /(mobile|scenario1|screens|avatar|ui-fixes|date-float|appver|composer-menu|cards|colors|profile-bg)\.spec\.ts/ },
  ],
});
