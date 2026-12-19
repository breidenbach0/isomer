import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const DAEMON_URL = 'http://127.0.0.1:4317';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      ['/api', '/mcp'].map((prefix) => [
        prefix,
        {
          target: DAEMON_URL,
          // The daemon only serves requests addressed to it by its own
          // host:port and origin, so present the dev server's calls that way.
          changeOrigin: true,
          configure: (proxy: { on: (event: string, cb: (proxyReq: any) => void) => void }) => {
            proxy.on('proxyReq', (proxyReq) => {
              if (proxyReq.getHeader('origin')) proxyReq.setHeader('origin', DAEMON_URL);
              proxyReq.removeHeader('sec-fetch-site');
            });
          },
        },
      ]),
    ),
  },
});
