# 0013. The mail server is asked before the first letter

**Status:** accepted, 30 Dec 2026 (#350). The owner chose a small Python script over a mail library for Node, and asked to keep an eye on how upstream sends.

**The problem.** Upstream takes almost every refusal by a mail server for a missing address, takes that letter off its list for good and does not keep the reason. A mail server that refuses everyone, for example because it does not accept the person's own address, cost one first letter with each try, and with the first try every reminder, answer and notice that waited.

**Decision.** Before the first letter of a send, `SubprocessMailCheck` runs `check_sender.py`. It signs in as upstream does, names the sender and up to five companies, one after the other, until the mail server takes one, takes that back and leaves. It never begins a letter. Only when the server takes one does upstream start to send.

**Why a script of our own.** Upstream has no command that only asks, and the app never changes upstream. Python's `smtplib` is what upstream uses, so the mail server gets the same words from both, and both read an answer in the same way. A mail library for Node would be one more dependency that sees the password, and would sign in in its own way.

**Why up to five companies.** One dead address says nothing about the person. Five in a row that are all refused most likely do. Each one more would be a name told to a mail server for nothing. A company with a full mailbox does not count, because upstream keeps such a letter.

**What it says.** Its answer is a result of the send like any other, with nothing gone and nothing lost.

| The mail server                                                      | The send                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------------- |
| takes one of the companies                                           | goes on                                                     |
| refuses the sender, or all companies because of its rules            | stops with `sender-refused`                                 |
| refuses all companies in another way                                 | stops with `addresses-refused`                              |
| takes nothing for now                                                | stops with `sending-limit` or `refused-for-now`             |
| refuses the login, has a bad certificate, or cannot be reached       | stops with the reason that upstream would have given        |
| gives an odd answer, or the script fails                             | stops with `sender-not-checked`, which is no refusal        |
| cannot be asked, because the person's address has special characters | goes on as it did before this decision, and the log says so |

After a stop the person can send all the same. Then nothing is asked, and the rules for the time after the first letter hold as before.

**The password.** One more program gets it: a script of about 190 lines, in the same sandbox as upstream, with an empty folder of its own and only the port for sending. The password is in the environment of that one process, and nowhere else. The words of the mail server stay in the process too. Only numbers, yes or no, and words from the script come out.

**Limits.** 120 seconds for the whole talk, 64 KB for all that the server says, and after 140 seconds the process is killed.

**What it costs.** One more login for each send. A yes is no promise: a server can refuse the letter itself, or begin to refuse later ([#364](https://github.com/MitchCroft/Unlisted/issues/364)). If the few companies that wait are really gone, the send stops until the person sends all the same or leaves them out.

**Not chosen.**

- **Send one letter as a trial.** That is what the app did, and it cost that letter and all follow-ups.
- **Send a mail to the person themselves first.** Many providers let anybody write to their own mailbox, so a yes would say little, and every send would leave a mail there.
- **Ask about each company.** It would double the talk, and tell a mail server about companies that may not get a letter today.
