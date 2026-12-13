import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e', testMatch: '**/*.spec.ts', fullyParallel: false, workers: 1,
  timeout: 60000, expect: { timeout: 15000 }, retries: 0,
  use: { browserName: 'chromium', headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure', viewport: { width: 1440, height: 1000 } },
  reporter: [['list'], ['html', { open: 'never' }]],
});
