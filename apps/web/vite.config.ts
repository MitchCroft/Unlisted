import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The oldest browsers that the app supports. They are the first with everything that src/ui needs, such as
  // popover. Named here, so that an update of Vite does not change them unseen.
  build: { target: ['chrome114', 'edge114', 'firefox125', 'safari17'] },
  test: {
    environment: 'jsdom',
    // Tests read the styles as text. Without this, Vitest gives them empty ones.
    css: true,
    setupFiles: ['../../packages/testing/src/egress/setup.ts', './src/test-setup.ts'],
  },
});
