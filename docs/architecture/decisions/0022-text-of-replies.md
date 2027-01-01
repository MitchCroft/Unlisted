# 0022. A program of our own gets the text of replies

**Status:** accepted, 31 Dec 2026 (#169). The owner approved the plan on the issue. Whether the app reads the text at all is a choice of each person (#459).

**The problem.** Upstream reads the replies of companies and says what they mean, but never gives their text. It keeps only the id of each mail that it has downloaded. Some of those mails are about something else, such as a receipt from a company where the person is a customer.

**Decision.** After upstream has read the mailbox, `SubprocessReplyTextReader` runs `read_replies.py`. It signs in once, opens the same folders as upstream so that nothing in them can change, looks for the mails with those ids and gives back their text. **It gives a text only when the mail itself names a request:** by the reference in its subject, because it answers the id of a letter, or, for the owner only, in its text. Of any other mail it says only that there is no text, and why.

**Why a program of our own.** The upstream tool has no command for it, and the app never changes that tool. Python's own library is what upstream uses, so both see the same ids and folders, and no new package gets to see the password. It also keeps the taking apart of a stranger's mail out of the app: the program runs in the same sandbox as upstream, with an empty folder, the port for reading and the one for looking up names.

**A mail that names the request only in its text is given apart** (`named-in-text`, the owner's decision of 31 December 2026, [#474](https://github.com/MitchCroft/Unlisted/issues/474)). Upstream acts on such a mail too, for example on an answer with a copy of the letter below it. The rest of it can be about other business between the person and the company, so **only the owner of the person gets its text**. A helper, also with "manage", sees only that a reply is there. [Decision 0029](0029-reading-what-companies-answer.md#check-now) says when the app uses one. The program gives the text only when:

- a person can see our reference in the text that is kept;
- no other reference is anywhere in the mail, also not a hidden one, or one that is not known here, and no id of a letter of another request. The program looks for them in the mail as it was written, in the text that is kept, and in all words of each page, because a page can write a reference with an entity or with a tag inside of it;
- the whole mail was read, so nothing that was cut off names another one;
- it is no report about a letter: no `mailer-daemon` or `postmaster`, no `X-Failed-Recipients`, no part that is a report or another mail.

Otherwise the app knows only the request (`only-in-text`).

**A reply that names only the company's own number has no text.** Since the release of 30 December ([#336](https://github.com/MitchCroft/Unlisted/issues/336)) upstream acts on one, if the mail provider vouches for the sender. The app then shows what the reply is, and gives no text (`names-no-request`, although the tool knew the request). The decision about #474 is only about our own reference.

**Which mail server it reaches.** The same as the check before a send, because one function starts both (`runMailProgram`): it asks `mailServers` before anything is made or started, and the program reaches only the addresses that were checked ([decision 0020](0020-checked-mail-servers.md)). A refusal is `server-not-usable`, and is in the log once. With STARTTLS, nothing that was said before the encryption counts.

**Limits.** All of them are in the program, because a mail or a server can be made to cost much.

| What                                        | How much                                          |
| ------------------------------------------- | ------------------------------------------------- |
| Mails in one run                            | 100, and the rest is `not-reached`                |
| The whole run                               | 240 seconds, and after 270 it is killed           |
| One mail                                    | the first 2 MB, and 10 seconds to take it apart   |
| Its text, and its sender and subject        | 100,000 and 1,000 characters, and it says so      |
| Memory                                      | 768 MB                                            |
| What the server says to one command         | 4 MB beside the mail                              |
| Mails with one id                           | the newest 20 in each folder                      |
| Mail to look through for one that has no id | the newest 20,000 in each folder, and 200 to read |

The app checks the answer again. It takes only mails and requests that it asked about, cuts and cleans each text once more, and quotes nothing of it in an error or a log line.

**What a person does not see in their mail program is left out:** scripts, styles, comments, and text that an element or the ones around it hide (`hidden`, `display`, `visibility`, no size, no height, far outside, or the colour of its background). So are characters that are invisible or turn the ones after them around. **It does not know style sheets**, so text that is hidden by a class is shown.

**Mails without an id.** For those, upstream writes down a hash of the mail. No server can look for that. So the program asks for the id lines of all mail since the first letter, as upstream does itself, and downloads the ones that have none to compare the hash. It does that only when such a mail is asked for.

**What it costs.** One more login after a look for replies, and a second program to keep in step with upstream. A live test compares the two, also on 400 random broken mails, and [the steps for a new version](../../upstream/versioning.md#upgrade-procedure) name it.

**Not chosen.** The packages `imapflow` and `mailparser` for Node, which were the first plan: two more dependencies with the password, and a stranger's mail taken apart in the process of the app.
