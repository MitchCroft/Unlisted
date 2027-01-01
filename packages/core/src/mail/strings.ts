import type { MailSettingsField } from './mail-settings.js';

/** What a person reads about mail settings and the password. No text here may take in a value that was typed. */

export const FIELD_NAMES: Readonly<Record<MailSettingsField, string>> = {
  settings: 'Mail settings',
  username: 'User name',
  sending: 'Sending mail',
  'sending.host': 'Server for sending mail',
  'sending.port': 'Port for sending mail',
  'sending.security': 'Security for sending mail',
  reading: 'Reading mail',
  'reading.host': 'Server for reading mail',
  'reading.port': 'Port for reading mail',
  'reading.security': 'Security for reading mail',
  mailboxes: 'Mailboxes to read',
};

export const PROBLEMS = {
  notSettings: 'These are missing or not in the right form.',
  unknownField: 'There is something here that the app does not know. Passwords are kept apart.',
  controlCharacter: 'Remove the line break, tab or other hidden character.',
  noUsername: 'Enter the name you log in to your mailbox with. It is often your whole address.',
  usernameCharacters:
    'Use only letters without accents, digits and signs. A space or a hidden character may have been pasted along, so clear the field and type the name.',
  host: 'Enter only the name or IP address of the server, such as mail.example.org. The port has a field of its own.',
  port: 'Enter a whole number from 1 to 65535.',
  security: 'Choose SSL/TLS or STARTTLS. Mail is never sent or read without encryption.',
  starttlsElsewhere:
    'STARTTLS can be used for reading mail only when the mail server is on the same machine as this app. Choose SSL/TLS.',
  noMailboxes:
    'Name at least one mailbox, or leave out the list to read the inbox and the spam folder.',
  mailboxName: 'Each mailbox needs a name, without a comma in it.',
  noInbox: 'Add INBOX to the list. Without it, most replies would not be read.',
} as const;

/** Behind the name of the field. The code MAILBOX-01 stands beside it. */
export const OWN_PORT =
  'Unlisted or its database uses this port itself, so no mail server can be used there. Look at the page of your mail provider for the right one.';

/** For an admin who allows a server. */
export const LIST_PROBLEMS = {
  website:
    'Ports 80 and 443 are for websites, and not for mail. A mail server at 443 would also keep Unlisted from loading its lists of companies. Enter the port for mail, such as 465, 587 or 993.',
  own: 'Unlisted or its database uses this port itself, so no mail server can be used there.',
  alreadyThere: 'This server is allowed already, with this port and for this use.',
} as const;

/** The same for a server that nobody knows and for one that is not allowed. Approved in #346, the port in #549. */
export const SERVER_NOT_USABLE =
  'Unlisted cannot use this server. Check the name and the port. If it is in your own network, or its port is unusual for mail, your admin has to allow it.';

export const PASSWORD_PROBLEMS = {
  noPassword:
    'Enter the password of your mailbox. Some mail providers, such as Gmail, need an app password here instead of your usual one.',
  passwordTooLong: 'Enter at most 1000 characters. Something else may have been pasted here.',
  passwordCharacters:
    'The app cannot log in with this password. Only the letters a to z, small or capital, digits, spaces and common signs such as ! and @ work. ' +
    'If you pasted it, a hidden character may have come along, so clear the field and type it. ' +
    'If your password has a letter with an accent, an emoji or a sign such as the euro in it, ' +
    'create an app password at your mail provider or change your password there, and enter the new one.',
} as const;

export const MICROSOFT_REASON =
  'Outlook.com, Hotmail and Live addresses do not work here, because Microsoft accepts only its own sign-in for them. ' +
  'You can use a different address, create a free Gmail address for this, or send the letters yourself from the send page.';

export const GMAIL_APP_PASSWORD_STEPS = [
  'Turn on 2-Step Verification in your Google Account.',
  'Open the app passwords page and create an app password. Any name will do.',
  'Copy the 16-character code that Google shows. It is shown only once.',
  'Paste the code here as the password.',
] as const;
