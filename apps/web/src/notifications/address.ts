/** The message centre. What goes to a phone leads to one message in it, so this address stays as it is. */
export const MESSAGES = '/messages';
export const messagePage = (id: string): string => `${MESSAGES}/${id}`;
/** The places outside the app that get messages. */
export const MESSAGES_OUTSIDE = '/account/messages';
