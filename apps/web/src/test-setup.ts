import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { lookAfterTest } from './accessibility/mistakes.test-helper.js';

// After what the test file does at the end itself, because Vitest starts with the last one.
afterEach(async (context) => {
  try {
    await lookAfterTest(context);
  } finally {
    cleanup();
  }
});

// jsdom has none of these. The tests look at what the app asks for: whether it looks right is tried in a
// real browser. Each one does only what the parts rely on.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
HTMLElement.prototype.showPopover = () => undefined;
HTMLElement.prototype.hidePopover = () => undefined;
window.matchMedia = (media) =>
  ({
    media,
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }) as unknown as MediaQueryList;
