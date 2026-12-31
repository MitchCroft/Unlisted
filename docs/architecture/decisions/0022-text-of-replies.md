# 0022. A program of our own gets the text of replies

**Status:** accepted, 31 Dec 2026 (#169). The owner approved the plan on the issue. Whether the app reads the text at all is a choice of each person (#459).

**The problem.** Upstream reads the replies of companies and says what they mean, but never gives their text. It keeps only the id of each mail that it has downloaded. Some of those mails are about something else, such as a receipt from a company where the person is a customer.

**Decision.** After upstream has read the mailbox, `SubprocessReplyTextReader` runs `read_replies.py`. It signs in once, opens the same folders as upstream so that nothing in them can change, looks for the mails with those ids and gives back their text. **It gives a text only when the mail itself names a request:** by the reference in its subject, or because it answers the id of a letter. Of any other mail it says only that there is no text, and why.

**Why a program of our own.** The upstream tool has no command for it, and the app never changes that tool. Python's own library is what upstream uses, so both see the same ids and folders, and no new package gets to see the password. It also keeps the taking apart of a stranger's mail out of the app: the program runs in the same sandbox as upstream, with an empty folder, the port for reading and the one for looking up names.

**What upstream acts on, and this does not give.** Upstream also takes a reference that is only in the text: in a copy of the letter below the answer, or in a report that a letter did not arrive. Then the app knows the request (`only-in-text`), and gives no text. That is what the approved rule says, and it is the safer way. Whether those are given too is decided in [#474](https://github.com/MitchCroft/Unlisted/issues/474).

**Neither does a reply that names only the company's own number.** Since the release of 30 December ([#336](https://github.com/MitchCroft/Unlisted/issues/336)) upstream acts on one, if the mail provider vouches for the sender. The app then shows what the reply is, and gives no text (`names-no-request`, although the tool knew the request). That can become part of #474 too.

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
