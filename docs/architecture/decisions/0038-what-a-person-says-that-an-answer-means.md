# 0038. What a person says that an answer means is their word, kept beside the answer

**Status:** accepted, 2 Jan 2027 (#523). The four choices and what each does are the owner's.

**The problem.** Upstream reads answers with regular expressions, and some come back `unclear`. Upstream then goes on as if nobody had written: a reminder goes that says "you have not answered". The person has read the answer and knows better.

**Decision.** The person says what this one answer means: deleted, nothing held, asks for an ID or more details, or refused. They can also take that back. It is stored in the row of the reply, with who and when, and the status is worked out from it. [The design](../../design.md#4-sending) has what each one does.

## Ways that were left out

| Way                                                     | Why not                                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `teach` a phrase to upstream                            | It would count for every answer of every company with these words. A letter with legal weight could go to somebody who wrote something else |
| Give upstream a made-up answer with a sentence it knows | Its record would say that the company wrote it. Nobody could tell the two apart later                                                       |
| Write into `state.json`                                 | The app conforms to upstream and never edits its record                                                                                     |
| A row in `reminder_kept_back`                           | It would need to be removed when a newer answer comes, and after a stop halfway nobody knows whether it still counts                        |

## How it holds

- **Worked out, and not written down twice.** `standingOf` takes the answers of a request in the order in which the app stored them, and says which one counts and whether a reminder may go. A newer answer with a meaning ends a choice by being there. No job has to run for it, so no stop can lose it.
- **Every place that asks for reminders kept back gets both reasons:** the pages, the job that writes, and the job that sends, right before each batch. Setting a reminder aside and saying what an answer means are two reasons, and ending one leaves the other.
- **One transaction** compares what was on the screen, saves the choice, writes the audit entry, ends an approval whose job has not begun and that names a letter to this company, and queues what upstream has to do. A reminder that is kept back and that no page shows also counts as a letter that the approval names. The job looks again before it asks upstream for the answer that declines.
- **Every other approval goes as it was approved.** The list of letters gets another version only when a letter to this company waits, because only then is it another one. The job compares every letter with what was approved in any case, so nothing goes that nobody saw.
- **Nobody ends an approval once its job runs,** also before the first letter. The job may have left letters out by then, and saves that only at its end. So the answer is `letters-on-their-way`. After a crash the job counts as failed about 2 minutes after the next start, and keeps nobody from it any more.
- **“ID or more details” puts a job in the queue also while the answer that declines waits,** when a job is about to take it out, by what somebody said before. The new one comes last, looks whether the answer is there, and has it written only when it is not.
- **If upstream's part does not work,** the choice still counts. A reminder that is still there is shown to nobody, and the job that sends takes it out before anything goes. Another letter stays on the page, which says that it was not set aside, and goes only if the owner approves it. An answer that declines is not there, the run says so (`no-answer-written`), and the same press asks for it again.
- **The time of an answer is not used to order them,** because the sender writes it.

## What it costs

- Ending a whole approval because of one letter means another look for the owner. Upstream sends all that waits, so the alternative was to change what somebody approved.
- Upstream still counts the request as open. Only the app knows that it is over, so it is not asked again after 180 days as after a real "deleted".
