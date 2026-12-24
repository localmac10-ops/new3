import { defineConfig } from '@playwright/test';

// Real service worker, real Web Workers, real files: these tests run against the production build.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 3,
  fullyParallel: true,
  reporter: 'line',
  use: { baseURL: 'http://localhost:4173', acceptDownloads: true, permissions: ['camera'], channel: 'chromium', launchOptions: { args: ['--use-fake-device-for-media-stream'] } },
  webServer: { command: 'npm run build && npm run preview', url: 'http://localhost:4173', reuseExistingServer: true, timeout: 120_000 },
  projects: [
    { name: 'mobile', use: { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
  ],
});
