import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: 'demo.spec.ts',
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5174', viewport: { width: 1280, height: 720 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader'] } },
  webServer: { command: 'npm run demo:dev', url: 'http://127.0.0.1:5174/b-feed/', reuseExistingServer: true, timeout: 30_000 },
});
