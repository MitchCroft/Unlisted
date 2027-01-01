# 0023. The record of a failed job has a reason from a fixed list

**Status:** accepted, 31 Dec 2026 (#255). The owner chose it over saying only that a job failed, with two additions: a job that was cut off is told apart from one that never started, and one sentence for each reason says what to do.

**Decision.** A job that fails gets one of the words below in its record (`JOB_FAILURES` in `core/src/jobs`). `whyJobFailed` has the sentence for each. The runner tells people of every failed job once, with the event `job_failed`, which carries the same word. Handlers never raise that event.

| Word                    | When                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-started`           | It is certain that the job never began                                                                                                                                |
| `not-allowed`           | Whoever asked for it may not manage the person any more                                                                                                               |
| `no-details`            | Nobody has filled in the details of the person. The handler says so before it calls upstream                                                                          |
| `letters-in-doubt`      | Nobody has said yet whether some letters went ([0024](0024-approvals-and-open-questions.md)). Upstream was not told to do anything                                    |
| `unknown-place`         | This version does not know the place of the person, so upstream was not started (JOB-09)                                                                              |
| `unknown-law`           | This version does not know the law of a letter that waits, or of an open request, so no mail was sent or read (JOB-09)                                                |
| `folder`                | The person's folder is missing, damaged, or not the one that the last job left ([0012](0012-no-job-on-another-copy.md)). It can also turn out after letters have gone |
| `system`                | The disk is full or refuses something, or no sandbox can be made                                                                                                      |
| `cut-off`               | The app that ran it is gone, or had no database for a minute. Something may have been sent                                                                            |
| `took-too-long`         | It was told to stop after 30 minutes                                                                                                                                  |
| `app-stopped`           | The app was stopped while it ran                                                                                                                                      |
| `wrong-password`        | The mail server refused the login ([0026](0026-the-list-and-what-people-are-told.md))                                                                                 |
| `nothing-sent`          | The job that sends letters sent none ([0028](0028-the-job-that-sends.md)). Everything still waits                                                                     |
| `sending-stopped`       | Some letters went or may have gone, and then the send ended                                                                                                           |
| `letters-changed`       | A letter to set aside or to mark as sent says something else by now, so it was left as it is                                                                          |
| `no-mailbox`            | A look for replies found no mailbox that passed its test ([0029](0029-reading-what-companies-answer.md))                                                              |
| `server-not-usable`     | A look for replies could not look up the name of a mail server, nobody knows it, or no admin has allowed it (MAILBOX-10)                                              |
| `mailbox-not-read`      | The look did not get to its end, for example because the connection was lost. Replies may be missing                                                                  |
| `mailbox-stops-reading` | Mail in the mailbox makes the record unusable, so the one from before is back. It is so each time (RECORD-01)                                                         |
| `upstream`              | Upstream did not do its work                                                                                                                                          |
| `other`                 | Nobody knows more. Also what is shown for a word that this version does not know, and for a job that failed before there were reasons                                 |

**Never free text.** The database code changes any other word to `other` before it is saved, and `Events` refuses it. So no text of an error, a letter or a reply can get into a record or a message, whoever writes the next handler. The log has the class and the code of the error.

**A handler can say why itself,** with `failure` in its result. When it throws, `jobFailureOf` picks the word from the class of the error. When the job was told to stop, that is the reason, whatever the handler says. A new word needs no migration.

**"Never started" and "cut off".** A process saves a sign of life right before it starts a job, and starts it only after a yes ([0008](0008-running-jobs-give-signs-of-life.md)). So a job that was cut off and has no sign of life never began, and nothing was sent. With one it counts as `cut-off`, also if it was only about to begin. The sentence then says that a letter may arrive twice.

**After a crash, starting it again often does not help.** The app then does not know how the job left the folder, so the person's next job fails with `folder` until an admin has looked ([0012](0012-no-job-on-another-copy.md)). So the sentence for `cut-off` also says whom to ask if it fails again.

**A process trusts its own memory first.** When the database has lost the start of a job that this process has run, the job counts as `cut-off`, whatever else keeps it from starting.

**Everybody is told once, also after a crash.** `job.told_at` says when it was done. Every 15 seconds and at each start, the runner takes the failed jobs without it, raises the event, and then writes the time. If one of these fails, the next round does it again. A round has at most 100 jobs, because with SQLite each one keeps the app waiting for some milliseconds. Those that went wrong come last, so they never keep the others from their turn. It can happen twice, also with two processes, and does no harm: there is one message for each person, kind and job, and only the first gives a message outside ([0019](0019-events-and-messages.md)). `Events` decides who is told, so somebody who may no longer see the person gets nothing.

**What it costs.**

- One more call to the database may be without an answer at the same time, beside the three of the queue. Telling people never takes a call that a running job needs.
- A message about a job that failed because the app was stopped comes at the next start.
- A database that loses changes it had confirmed can lose the sign of life of a job that began. That job then counts as `not-started`. The same settings prevent it as in [0008](0008-running-jobs-give-signs-of-life.md).
- Jobs that failed before the upgrade have no reason, and nobody is told of them now.

**Not chosen.**

- **The text of the error in the record.** It would help more, but it can hold a name or a part of a letter.
- **Handlers raise the event.** A job that never started, or whose app is gone, has no handler that could.
- **The event in the same step as the end of the job.** Then nothing would have to be tried again. But who is told is decided by `AccessService`, not by the database code, and the queue would wait for it.
