import { defineConfig, devices } from '@playwright/test';

/**
 * Calls e2e (S7): real Go server + throwaway postgres + REAL coturn container (docker, loopback-mapped ports, test-only secret).
 * Own config/global setup so the shared dist is never rebuilt. Run: npx playwright test -c playwright.calls.config.ts
 * Chromium uses fake media devices; WebKit and Firefox have none, so e2e/syntheticMedia.ts replaces getUserMedia with a synthetic
 * stream (oscillator + moving canvas) in every context they open (fixtures.ts). Pick projects with --project=chromium --project=webkit [--project=firefox].
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: /calls\.spec\.ts/,
  globalSetup: './e2e/calls.globalSetup.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir: process.env.E2E_CALLS_OUT ?? 'test-results-calls',
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { locale: 'en-US', trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // ignore-certificate-errors: Chromium cannot trust the throwaway CA of the TURNS test (system roots only); TEST CONFIG ONLY.
        // The certificate chain itself is verified with openssl in calls.globalSetup.ts.
        launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors'] },
        ignoreHTTPSErrors: true,
        permissions: ['microphone', 'camera'],
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    {
      name: 'firefox',
      // Firefox ignores loopback ICE addresses by default; the test coturn is on 127.0.0.1 (host mapping). Test config only.
      use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'media.peerconnection.ice.loopback': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } } },
    },
  ],
});
