# 0008. The database locks a person, and running jobs give signs of life

**Status:** accepted, 29 Dec 2026. That a job which was cut off is marked as failed and not repeated is the owner's decision (#12).

**Decision.** The lock of isolation rule 4 is a unique index in the database: one job in the state `running` per person. While a job runs, its process adds one to a counter in the job's row every 15 seconds. Another process that sees the same number in 8 looks, 15 seconds apart, takes the job for abandoned and marks it as failed. That frees the person.

**Why the lock is in the database.** It holds against every process that uses the database, whatever the code does. Finding the next job and marking it is one statement, and on Postgres a job that another process is just claiming is skipped.

**Why a counter.** A process that starts has to tell a job that was cut off from one that another process still runs. Marking every running job as failed at the start would be wrong for the second kind, and the person's next job would start beside the first.

- No times are compared. The clocks of two processes can differ, and be set. Each process counts its own looks, spaced by a timer that nobody can set. For the same reason the order of the queue is a counter and not the time a job was queued.
- A process that has had no confirmed sign of life for 1 minute tells its job to stop. That is well before the 2 minutes after which another process may take over. The minute starts when a call is sent, so an answer that comes late counts as late, also the answer to the claim itself.
- The same rule covers a crash at any point after the claim, a claim whose answer was lost, and an end that could not be saved. None of them needs code of its own.

**Consequences.**

- After a crash or a restart, a job that was cut off is shown as running for about 2 more minutes, and only then as failed. That person's other jobs wait as long. Other people's jobs start at once.
- A job is claimed once and never goes back to the queue. So a job whose claim was cut off fails without having run, and the person has to start it again.
- A handler that takes no notice of being told to stop keeps its person locked for as long as it runs. It gives up its place, so other people's jobs go on, and the log says so. Only starting the app again ends that.
- With two or more processes on one database, two cases remain in which jobs of one person can overlap. A process that is frozen for more than 2 minutes and then goes on, for example by `docker pause`, cannot be told from one that is gone. Its job goes on until it hears that it was taken away, within 15 seconds, and has stopped. And a job that ignores being told to stop, in a process that cannot reach the database for more than 2 minutes, goes on beside the next one. Upstream's own lock on the person's folder is what is left then. With one process neither can happen, because it never takes its own jobs for abandoned.
- All processes on one database have to use the same interval.

**Alternatives considered.**

- **A time in the row until which the job is held.** Shorter to write, but a clock that is wrong or set would free a person too early or never.
- **A lock of the operating system or of a Postgres session,** as the start of the app uses. It would free the person at once after a crash. But a Postgres session can end while the process and its job go on, and SQLite would need a second lock file for each job.
- **Marking all running jobs as failed at the start.** Right for one process, and wrong as soon as there are two, which also happens for a moment when a container is replaced.
