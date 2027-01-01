# 0014. The mail server is asked before the first letter

**Status:** accepted, 30 Dec 2026 (#350). The owner chose a small Python script over a mail library for Node, and asked to keep an eye on how upstream sends.

**The problem.** Upstream takes almost every refusal by a mail server for a missing address, takes that letter off its list for good and does not keep the reason. A mail server that refuses everyone, for example because it does not accept the person's own address, cost one first letter with each try, and with the first try every reminder, answer and notice that waited.

**Decision.** Before the first letter of a send, `SubprocessMailCheck` runs `check_sender.py`. It signs in as upstream does, names the sender and up to five companies, one after the other, until the mail server takes one, takes that back and leaves. It never begins a letter. Only when the server takes one does upstream start to send.

**Why a script of our own.** Upstream has no command that only asks, and the app never changes upstream. Python's `smtplib` is what upstream uses, so the mail server gets the same words from both, and both read an answer in the same way. A mail library for Node would be one more dependency that sees the password, and would sign in in its own way.

**Why up to five companies.** One dead address says nothing about the person. Five in a row that are all refused most likely do. Each one more would be a name told to a mail server for nothing. A company with a full mailbox does not count, because upstream keeps such a letter.

**Since the release of 30 December** ([#336](https://github.com/MitchCroft/Unlisted/issues/336)) upstream itself keeps a letter when the mail server says that the refusal is about the sender or its own rules. The script reads those words as upstream does. So such a stop is `sender-refused` and names no company: nothing is known against any of them, and nobody should set their letters aside. "Send all the same" then costs no letter, and stops after four. The check stays, because many servers give no reason, and then upstream still takes the letter off its list.

**What it says.** Its answer is a result of the send like any other, with nothing gone and nothing lost.

| The mail server                                                      | The send                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| takes one of the companies                                           | goes on                                                                |
| refuses the sender, or all companies because of its rules            | stops with `sender-refused`                                            |
| refuses all companies, and not all because of its rules              | stops with `addresses-refused`                                         |
| takes nothing for now                                                | stops with `sending-limit` or `refused-for-now`                        |
| refuses the login, has a bad certificate, or cannot be reached       | stops with `wrong-password`, `bad-certificate` or `server-unreachable` |
| gives an odd answer, or the script fails                             | stops with `sender-not-checked`, which is no refusal                   |
| cannot be asked, because the person's address has special characters | goes on as it did before this decision, and the log says so            |

After a stop the person can send all the same. Then nothing is asked, and the rules for the time after the first letter hold as before. Since #364 a mail server that refuses everyone without saying why then costs two reminders or answers, or one first letter, and no longer all that wait.

### What companies that are gone cost

The mail server says yes as soon as it takes one company. The careful rule from #328 stays beside that: **until the mail server has taken a letter, a send ends at the first address that it refuses.** So a person whose first few companies are really gone has to send several times. Measured with the pinned release of the tool, with first letters only, and held by a test (`gateway/send-contract.ts`):

| Companies that are gone, before those that are there | Presses of "send", with "send all the same" where it is offered | Presses when the letters that the result names are set aside |
| ---------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| 4, before 3                                          | 5                                                               | 2                                                            |
| 5, before 3                                          | 7: one that asks, one all the same, and then five more          | 2                                                            |
| 6, before 2                                          | 9                                                               | 3                                                            |

Each press that sends takes one letter to a company that is gone off the list, and no other. Nobody is stuck for good. When the mail server says yes at the second to fifth company, the send begins, and ends at the first one that is gone. The result then also names the ones after it that were refused when the server was asked (#427). It names none that was put off, that has a full mailbox, or that was refused because of the sender or the server's rules, and none that the send came to. The page offers to set aside all named letters in one step, and says for each what that means. Nothing is set aside without that press. That has a price of its own: a company whose letter is set aside is left out from then on, while upstream keeps the page of a company, if it has one, for a letter that was refused.

**The password.** One more program gets it: a script of about 240 lines, in the same sandbox as upstream, with an empty folder of its own. The sandbox allows it two ports: the one for sending, and 53 for looking up the name of the server. Port 443, which every job of upstream gets, is not for it. The password is in the environment of that one process, and nowhere else. The words of the mail server stay in the process too. Only numbers, yes or no, and words from the script come out.

**Limits.** 120 seconds for the whole talk, 64 KB for all that the server says, and after 140 seconds the process is killed.

**What it costs.** One more login for each send. A yes is no promise: a server can refuse the letter itself, or begin to refuse later. Then the send ends after two refusals in a row, or after three or four when the server says that it is because of its rules ([#364](https://github.com/MitchCroft/Unlisted/issues/364)). If companies that come first are really gone, the person has to send several times, as the table above says.

**Not chosen.**

- **Send one letter as a trial.** That is what the app did, and it cost that letter and all follow-ups.
- **Send a mail to the person themselves first.** Many providers let anybody write to their own mailbox, so a yes would say little, and every send would leave a mail there.
- **Ask about each company.** It would double the talk, and tell a mail server about companies that may not get a letter today.
