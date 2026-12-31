# 0018. The shared parts of the look are our own, without a library

**Status:** accepted, 31 Dec 2026 (#365).

**Decision.** The buttons, fields, dialogs and all other parts in `apps/web/src/ui` are written with React, plain CSS and the browser's own elements. No library of parts, icons or styles is used.

**Why.** The app has to be kept up for years, work without an outside server, and run under a strict content security policy. The parts that are hard to get right by oneself are now in the browser: `dialog` keeps the focus inside and gives it back, `popover` puts a hint above everything else, and radio buttons and lists come with their keys. What is left is small. A library would bring its own look, which would have to be changed to the one of the mock-ups, and several of them write styles into the page, which a strict policy refuses.

**What follows from it.**

- **Browsers from about 2024 on.** The hint needs `popover`: Chrome and Edge 114, Firefox 125, Safari 17. `apps/web/vite.config.ts` names these, so that an update of the build tool does not change them unseen. Older ones are not supported.
- **Colours are variables** with `light-dark()`. The build tool rewrites that for browsers that do not know it. The attribute `data-theme` on the page decides, and without it the system does.
- **A kept choice of light or dark has to be there before the first picture.** The policy allows no script in the page, so `public/theme-start.js` is a small file of its own that the page loads first.
- **The theme is behind `ThemeStore`,** which keeps it in the browser now. The account can be a second place later.
- **Links are real links,** and `OpenPage` takes over a click on them. Which screen an address shows is decided by a small part of our own, `apps/web/src/pages` (#442). `react-router` has much more than is needed here, and `wouter` is kept up by few people. The screens know only `OpenPage`, so this can change later without touching them.
- **All sentences of the parts are in `texts.ts`,** and a test finds others.
- **Fonts are files in `public/fonts`,** with their licences beside them, so that the build has both (SIL Open Font License 1.1). They come unchanged from the npm packages `@fontsource-variable/public-sans` 6.0.2 and `@fontsource-variable/source-serif-4` 6.0.3, and hold the letters of western Europe.

**What the tests do not see.** They run in jsdom, which draws nothing and has no `popover` and no `showModal`, so `test-setup.ts` stands in for those. Widths, real focus and the policy were tried by hand in Chromium. #50 brings tests in a real browser.
