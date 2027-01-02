/**
 * What the part "Your mailbox" says, in one place so that it can be translated. The names of the fields, what
 * is wrong with one, and the steps to an app password come from `packages/core`.
 *
 * `you` is for somebody who sets up their own requests, `them` for whoever does it for somebody else.
 */
const you = {
  title: 'Your mailbox',
  lead: 'Unlisted sends the letters from your mailbox and reads the answers there: in the inbox and the spam folder.',
  connect: 'Connect my mailbox',
  byHand: 'I send every letter myself',
  byHandSmall: 'You copy each letter into your own mail. Unlisted needs no password then.',
  microsoftText:
    'Microsoft accepts only its own sign-in for them. You can enter a different address in “About you”, create a free Gmail address for this, or send the letters yourself.',
};

const them: typeof you = {
  title: 'The mailbox',
  lead: 'Unlisted sends the letters from their mailbox and reads the answers there: in the inbox and the spam folder.',
  connect: 'Connect their mailbox',
  byHand: 'I send every letter myself',
  byHandSmall: 'You copy each letter into a mail of theirs. Unlisted needs no password then.',
  microsoftText:
    'Microsoft accepts only its own sign-in for them. You can enter a different address in “About the person”, create a free Gmail address for this, or send the letters yourself.',
};

export const mailboxTexts = { you, them } as const;

export const texts = {
  saveFirst: 'Save the details above first. Then this part opens.',
  theMailbox: 'the mailbox',
  how: 'How the letters go',
  choosing: 'Saving it',
  byHandSaved: 'Saved. Unlisted does not ask for a mailbox any more.',
  byHandOver: 'Saved. Until a mailbox is connected, you still send every letter yourself.',
  notChosen: 'How the letters go could not be saved',
  withoutMailbox:
    'Unlisted reads no replies then. When a company answers, add the answer to its request. Otherwise Unlisted writes a reminder after some weeks. You check it, and send it yourself. You can connect a mailbox here at any time.',
  ownerForGood:
    'You can finish the set-up like this. Only the owner can choose it for good: until then the overview says that no mailbox is connected.',
  onlyOwnerChooses: 'Only the owner of these requests can change how the letters go.',
  stillConnected:
    'A mailbox is still connected. To send every letter yourself, disconnect it. Until then Unlisted uses it.',
  disconnect: 'Disconnect the mailbox',
  disconnecting: 'Disconnecting',
  disconnected:
    'The mailbox is disconnected, and its password is removed. From now on you send every letter yourself.',
  notDisconnected: 'The mailbox could not be disconnected',
  onlyOwner:
    'Only the owner of these requests can connect a mailbox or change it. What stands here is how it is now.',
  helperNone: 'No mailbox is connected.',
  helperReconnect: 'The mailbox has to be connected again.',

  // The form
  provider: 'Mail provider',
  providerHint:
    'The company that runs the mailbox. For Gmail everything is filled in. For others you need the names of their mail servers, which their help pages list.',
  providers: {
    gmail: 'Gmail',
    custom: 'Another one',
    microsoft: 'Outlook.com, Hotmail or Live',
  } as Readonly<Record<string, string>>,
  microsoft: 'These addresses do not work here',
  gmailSteps:
    'Gmail needs an app password, which is a code that works only for this. This is how to get one:',
  openPage: 'Open the page',
  usernameHint:
    'What you sign in to the mailbox with. For most providers it is the whole email address.',
  wholeAddress: 'Enter the whole email address, with the part after the @.',
  serverHint:
    'The help pages of the mail provider name it, often as “SMTP” for sending and “IMAP” for reading. A server in your own network works only after your admin has allowed it.',
  serverExample: 'mail.example.org',
  password: 'Password',
  passwordHint:
    'The password of the mailbox. If the provider offers app passwords, make one for this. Unlisted keeps it encrypted, and never shows it again.',
  appPassword: 'App password',
  appPasswordHint:
    'The code of 16 letters that Google shows. It works only for this. Unlisted keeps it encrypted, and never shows it again.',
  passwordGone: 'What you entered is no longer on this page. Enter it again to try once more.',
  ports: 'Ports and encryption',
  portHint: {
    sending:
      'Usually 465 with SSL/TLS, and 587 with STARTTLS. Others need the permission of your admin.',
    reading: 'Usually 993. Others need the permission of your admin.',
  },
  securityHint:
    'How the connection is encrypted. Unlisted never sends a password without encryption.',
  ssl: 'SSL/TLS',
  starttls: 'STARTTLS',
  test: 'Test the connection',
  testHint: 'This saves the mailbox and signs in to it. No mail is sent.',
  starting: 'Starting the test',
  keepOld: 'Keep it as it was',

  // What is there, and what came of the test
  factUser: 'User name',
  factServer: (host: string, port: number) => `${host}, port ${String(port)}`,
  change: 'Change it',
  again: 'Test again',
  running:
    'The test is not over yet. It can take a minute, and this page shows the result by itself.',
  notLooked: 'Unlisted could not look for the result just now. It tries again by itself.',
  passed: 'It works. Unlisted can send from this mailbox and read the answers. No mail was sent.',
  never: 'This mailbox was not tested yet',
  neverText: 'It was changed since, or the last test broke off. Test it before you start.',
  refusedTwice: 'The mailbox did not accept this password twice',
  refusedTwiceText:
    'Unlisted does not try it again, because some providers lock a mailbox after a few wrong ones. Enter a new one.',
  notOpened: 'The saved password cannot be used any more',
  notOpenedText: 'Enter it again to connect the mailbox.',
  otherAddress: (from: string, username: string) =>
    `The letters go out from ${from}, and Unlisted signs in as ${username}. That works only if the mail provider lets this mailbox send from the first address. If one of them changed since the last test, test again.`,
  notSaved: 'The mailbox could not be saved',
  notTested: 'The test could not be started',
  notKnown: {
    saving: 'Unlisted does not know whether the mailbox was saved',
    testing: 'Unlisted does not know whether the test was started',
    removing: 'Unlisted does not know whether the mailbox was disconnected',
    choosing: 'Unlisted does not know whether your choice was saved',
  },
  tooMany: 'Too many tries for now',
  wait: (time: string) => `Try again in ${time}. Nothing was changed.`,
  unreadable: 'The details cannot be read any more. Enter them again above first.',

  sending: 'When it wanted to send:',
  reading: 'When it wanted to read:',
  wrongPassword:
    'The mailbox did not accept the user name or the password. Enter the password again, without anything before or after it.',
  wrongAppPassword:
    'The mailbox did not accept this password. Copy the code again, without anything before or after it. The usual Google password does not work here.',
  unreachable:
    'The mail server did not answer, or offers no safe connection. Check its name and port, or try again later.',
  unreachableGmail:
    'Gmail ended the connection. The most likely reason is a wrong app password: create a new one and enter it. If it is right, try again later.',
  badCertificate:
    'The mail server could not prove that it is the right one: its certificate is not valid for this name. Nothing was sent to it. Check the name of the server, or ask your admin.',
  notUsable: {
    askAdmin:
      'Unlisted cannot use this server. Check the name and the port. If it is in your own network, or its port is unusual for mail, your admin has to allow it.',
    /** For an admin. The name of the page for it follows, as a link. */
    allow:
      'Unlisted cannot use this server. Check the name and the port. If it is in your own network, or its port is unusual for mail, allow it under',
  },
  senderRefused:
    'The mail server does not let this mailbox send from the address in the details. Use that address here, or allow it at the mail provider.',
  senderNotChecked:
    'The mail server did not say whether it takes letters from the address in the details. Test again.',
  busyServer: 'The mail server takes nothing more for now. Test again in a few hours.',
  specialAddress:
    'The mail server cannot use an address with special characters. Enter another address in the details.',
  diskFull: 'The disk of the server is full, so the test could not run. Tell your admin.',
  brokeOff: 'The test did not come to an end. Test again.',
  foldersNotFound: (names: string) => `These folders are not in the mailbox: ${names}.`,
  readUsual: 'Read the inbox and the spam folder',
  testFailed: 'The test failed',
} as const;
