import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: 'playground.spec.ts',
  reporter: 'list',
  workers: 1,
  // WSLのheadless環境にはGPUコンテキストがないため、ソフトウェアWebGL基準を明示する。
  use: { baseURL: 'http://127.0.0.1:5173', viewport: { width: 1280, height: 720 }, launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader'] } },
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:5173', reuseExistingServer: true, timeout: 30_000 },
});
