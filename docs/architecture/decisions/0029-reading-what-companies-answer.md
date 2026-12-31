# 0029. Three ways to deal with what companies write, and reminders that wait for a look

**Status:** accepted, 31 Dec 2026 (#459, and the first part of #183). Both choices are the owner's. The job that looks into the mailbox comes with the next part of #183, and adds its steps to this page.

## Three ways for the texts

**Decision.** The owner of a person chooses how the text of what companies write gets into the app (`person.reply_texts`):

| Way                         | Who reads the text in the mailbox | What the app keeps                                     |
| --------------------------- | --------------------------------- | ------------------------------------------------------ |
| `read-by-the-app` (default) | The app                           | The text beside its request, for 12 months             |
| `pasted`                    | The person                        | Only what they paste, and the texts that are there     |
| `nothing`                   | The person                        | No text. Those that are there are deleted, after a yes |

- **It is about the texts only.** Upstream looks into the mailbox in all three ways, because it has to know who answered. That a company answered, and what upstream took it to mean, stays as well ([0013](0013-stored-replies.md)).
- **The server decides, and not the page.** Whatever stores or fetches a text asks for the way as it is at that moment, so a job that was queued before the change keeps to the new one.
- **Only the owner of the person can choose.** The texts are what companies wrote to them. A helper gets `only-the-owner`.
- **"Nothing" asks first,** with the number of texts, and counts only for that many. If one more has come since, it asks again. The change and the number are in the audit trail, never what a text said.
- **A choice that is damaged counts as "nothing"** until somebody chooses again: the app fetches and keeps no text, and the log has it (`JOB-08`).
- **Before this, there was a switch with on and off.** An upgrade makes `read-by-the-app` of on and `nothing` of off, so nobody's texts are kept against what they chose.

## A look that failed holds reminders back

**The problem.** A reminder says "you have not answered". If the last look into the mailbox failed, nobody knows whether that is true.

**Decision.** `mailbox_look` has one row for each person, about their last look: when it began, whether it got to its end, and why not. While it did not, **no reminder and no final notice goes.** That ends with a look that works, or when the owner says "I looked myself, there is no answer".

| Where                     | What happens while they wait                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `prepare`                 | First letters are written, and no new reminder. Upstream has a step of its own for reminders, and the adapter leaves it out |
| The page with the letters | `remindersWait` says so, beside each letter's own kind                                                                      |
| An approval               | Refused with `look-failed` if a reminder or a final notice is to go. With those set aside, the others can go                |
| The job that sends        | Asks again before each letter ([0028](0028-the-job-that-sends.md)), so a look that fails after the approval counts too      |

- **Why the other letters wait too,** until the reminder is set aside: upstream sends everything that waits, and cannot hold one letter back. It can only leave it out. A reminder that was set aside is written again by a later `prepare`, so nothing is lost by that.
- **The row is saved before the mailbox is opened, as a look that did not get to its end.** So a look that was cut off, also by a power cut, counts as one that failed. Nothing has to run afterwards for that.
- **"I looked myself" is for one failed look.** The next look that fails makes them wait again. Only the owner can say it: a helper does not see that mailbox, and only the owner lets letters go.
- **Nothing waits for somebody without a mailbox in the app.** They send by hand and look themselves. Nothing waits either as long as nobody has looked yet.
- **What is damaged there counts as a look that failed,** so that no reminder goes by mistake. The next look repairs it.
- **It holds nothing of any mail:** no sender, no subject, only counts, times and a word from the fixed list of [0023](0023-why-a-job-failed.md).
