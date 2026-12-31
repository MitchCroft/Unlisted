/* global document, localStorage */
// The page loads this before it shows anything, so that a kept choice of light or dark does not flash in
// the other one. It is a file of its own because the content security policy allows no script in the page.
// src/ui/theme.tsx does the same later, and a test checks that both agree.
try {
  const kept = localStorage.getItem('unlisted-theme');
  if (kept === 'light' || kept === 'dark') document.documentElement.dataset.theme = kept;
} catch {
  // The browser keeps nothing for this page. Then it looks the same as the system.
}
