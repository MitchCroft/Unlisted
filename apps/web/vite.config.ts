import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The oldest browsers that the app supports. They are the first with everything that src/ui needs, such as
  // popover. Named here, so that an update of Vite does not change them unseen.
  build: { target: ['chrome114', 'edge114', 'firefox125', 'safari17'] },
  // For developers: the real server, as `npm run dev:server` starts it. It has to have the address of this one
  // as its BASE_URL, http://localhost:5173, or it refuses to sign anybody in.
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
  test: {
    environment: 'jsdom',
    // A test that runs out of time goes on behind the next ones and makes them all fail. On a busy machine on
    // GitHub, 5 seconds were too short for the first page of a file.
    testTimeout: 30_000,
    // For the one test with the real server. Vitest looks for a package of this name.
    alias: {
      'vitest-environment-page-and-server': `${import.meta.dirname}/src/auth/page-and-server.test-environment.ts`,
    },
    // Tests read the styles as text. Without this, Vitest gives them empty ones.
    css: true,
    setupFiles: ['../../packages/testing/src/egress/setup.ts', './src/test-setup.ts'],
  },
});
