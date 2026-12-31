/** What every screen says while it waits for the server, in one place so that it can be translated. */
export const texts = {
  couldNotLoad: (what: string) => `Unlisted could not load ${what}`,
  tryAgain: 'Try again',
} as const;
