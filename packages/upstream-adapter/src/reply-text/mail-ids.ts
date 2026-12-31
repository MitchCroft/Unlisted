/** An honest line of a mail is not longer, and an id is in one line. */
const LONGEST = 900;
/** What upstream writes down for a mail without an id (`inbound.read_message`). */
const HASH = /^sha256:[0-9a-f]{64}$/;

/**
 * Whether a mail server can be asked for this id. Strangers choose the ids. Only letters that every mail
 * server takes go into a command, so no id can hold a second one. The program puts it in quotes.
 */
export const canBeLookedFor = (mailId: string): boolean =>
  HASH.test(mailId) || (mailId.length <= LONGEST && /^[!-~](?:[ -~]*[!-~])?$/.test(mailId));
