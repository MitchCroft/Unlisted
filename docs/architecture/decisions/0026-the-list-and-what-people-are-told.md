# 0026. What a job changed is saved with the list of requests, and told from there

**Status:** accepted, 31 Dec 2026 (#175).

**Decision.** After each job, also one that failed, the app reads the person's record again, brings the stored list of requests up to date and compares it with what was there before. What the person has to be told goes into the table `untold_news`, in the same step as the list. Then it is told, and removed from there. All of it is in `packages/core/src/changes`:

- `whatHappened` compares two states of the list and says which events that makes.
- `AfterJobs` goes around the handlers of the jobs, inside the check of the records ([0012](0012-no-job-on-another-copy.md)). So the person is still held.
- `UpToDate` does the work, and every 15 seconds and at each start what is left over.

**Each change is told once.**

| What happens                                             | Why nothing is lost or told twice                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app ends after the list was saved                    | The news is in the database. The next start tells it                                                                                                                      |
| The app ends after it told people, before it noted so    | It is told again with the same job, and `Events` has one message for each person, kind and job ([0019](0019-events-and-messages.md))                                      |
| Two processes do it at once                              | Only one save of the list succeeds ([0011](0011-stored-requests.md)), and only that one brings news. Telling it twice is as above                                         |
| A person already has requests when the app first looks   | The first read is before their next job, and tells nothing. What that job does is news                                                                                    |
| A stored request is damaged                              | It is repaired before the job. If something was new about it just then, nobody is told of that                                                                            |
| A job was cut off, and an admin says "use what is there" | The person is told what that job did. When an older copy takes the place of a newer one, nobody is told of the difference, and the next job tells only what it did itself |

**When it does not work.** It is tried once in the job, for 10 seconds at most, and for 2 when the app stops. It never changes how the job ended. The list then waits for the next look, which takes everybody whose last job left another record than the one that the list was read from (`read_model.read_from`). It takes only that record, so it never shows what a job has done halfway. An entry in the log has the code JOB-07, once for each cause. What only the job knew is kept in memory until it is saved, and is lost if the app ends before.

**A handler has three things to say** in its result, besides how it ended:

- `saveFirst`: what has to be saved before the list, such as what came of a send (`SendingRepository.end`). If it fails, the list waits.
- `stopped`: why sending or reading mail ended early.
- `happened`: what only the job knows.

**What is told.** `letters_ready` for letters to look at, `action_needed` for forms, for answers about an identity or details, for letters that came back, for answers that did not go and for replies that somebody has to read or that want a link opened, `reply_received` for a request with a new reply of which nothing else is told ([0029](0029-reading-what-companies-answer.md)), `request_overdue` for a reminder, `final_notice_due` for a second refusal, and `batch_sent` for what went. An event holds references of requests and nothing else. The database code refuses anything else before it gets into `untold_news`, as `Events` does.

**A letter went only when the record says that it was mailed.** That it no longer waits says nothing: it can have been refused or set aside, or the company answered before it went again. Upstream notes the `Message-ID` of each letter that it mailed, and none for a letter that a person marked as sent or that a reply took for sent. So the app stores the newest one with each request. If there is a newer one after the job, the new lines in the history say which letters went. For a letter that goes when another one of its request came back just before, upstream writes no line. Then it is the one that waited last. All of this is in the record, so it is right also after a restart, when nobody knows which job it was.

**When `saveFirst` fails,** the list waits, and no other job of that person starts: it could send again what the app does not know of yet. The app tries again every 15 seconds. The log says so once for each person, as an error with JOB-07, and each job that did not start fails with the reason `not-started`, which the person is told. When it can never work, because of a mistake in the app, that goes on until the app is started again. What was to be saved is lost then. For a send, that is what became of its letters. They are still open in the database, so what the record does not settle is asked, as after a crash ([0024](0024-approvals-and-open-questions.md)). Nothing is sent before that.

**Letters of which nobody knows whether they went** ([0024](0024-approvals-and-open-questions.md)) are looked at in the same read of the record, and before the list is saved: only the app knows their address. Nothing is settled from a record that the list may not take over. The parts are around each other in this order: the check of the records, `AfterJobs`, `OpenQuestions`, the job. The look at the record that `OpenQuestions` takes tells nobody anything, so everything new has to be noted before it. When the person says that a letter went, or counts it as sent, nobody is told that the app sent it.

**A refused password** makes `credentials_failed`, and the mailbox needs a new connection (`MailboxConnections`, for #173). Only `wrong-password` does that. After a lost connection, or when the server refuses a letter, the same password works the next time.

**What it costs.**

- A list that cannot be read stays as it is, and is tried every 15 seconds. That is one read of the rows and the file.
- A job starts only when the list could be brought up to date before it, or the record is the problem. Without the database it would not start anyway.
- A refused password gives two messages: that the mailbox needs attention, and that the job failed.
- `reminder_ready` is not used yet. It is for the schedule (#24).

**Not chosen.**

- **Taking what went from the result of the job.** That is gone after a crash. Together with what the record says, the same letter could be told twice.
- **Working out the news again after a crash.** After the list is saved, there is nothing left to compare with.
- **Saving the messages in the same step as the list.** Who is told is decided by `AccessService`, not by the database code.
- **Trying again inside the job until it works.** The person would be held for that long, and a job without a sign of life for a minute counts as failed ([0008](0008-running-jobs-give-signs-of-life.md)).
- **Raising events before the list is saved.** A crash in between tells the same change twice, under two jobs.
