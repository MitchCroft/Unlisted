/** What the pages say that belong to no screen, in one place so that it can be translated. */
export const texts = {
  tabTitle: (page: string) => `${page} - Unlisted`,

  unknownTitle: 'This page does not exist',
  unknownLead:
    'The address may have a typing mistake, or the page may have moved. Nothing has changed or is lost.',
  toStart: 'Go to the start page',

  leaveTitle: 'Leave without saving?',
  leaveText: 'You changed something on this page that is not saved. It is lost when you leave.',
  leaveYes: 'Leave without saving',
} as const;
