import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  base: mode === 'demo' ? '/b-feed/' : '/',
  server: {
    host: '0.0.0.0', port: 5173, strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:8765' },
  },
}));
