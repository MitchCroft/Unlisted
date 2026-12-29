# 0008. The database locks a person, and running jobs give signs of life

**Status:** accepted, 29 Dec 2026. That a job which was cut off is marked as failed and not repeated is the owner's decision (#12).

**Decision.** The lock of isolation rule 4 is a unique index in the database: one job in the state `running` per person. While a job runs, its process adds one to a counter in the job's row every 15 seconds. Another process that sees the same number in 8 looks, 15 seconds apart, takes the job for abandoned and marks it as failed. That frees the person. Each start of a job gets a random mark, and a process gives signs of life and saves the end only for the start with its own mark.

**Why the lock is in the database.** It holds against every process that uses the database, whatever the code does. Finding the next job and marking it is one statement, and on Postgres a job that another process is just claiming is skipped.

**Why a counter.** A process that starts has to tell a job that was cut off from one that another process still runs. Marking every running job as failed at the start would be wrong for the second kind, and the person's next job would start beside the first.

- No times are compared. The clocks of two processes can differ, and be set. Each process counts its own looks, spaced by a timer that nobody can set. For the same reason the order of the queue is a counter and not the time a job was queued.
- A process that has had no confirmed sign of life for 1 minute tells its job to stop. That is well before the 2 minutes after which another process may take over. The minute starts when a call is sent, so an answer that comes late counts as late, also the answer to the claim itself.
- The same rule covers a crash at any point after the claim, a claim whose answer was lost, and an end that could not be saved.

**Why a mark, and why ask again.** The index can refuse only what the database knows. It does not know of a job that goes on in a process that was frozen, or whose start it has lost, for example after a failover to a server that was behind.

- Without a mark, the first process would give its signs of life for the second start of the same job, and neither would notice the other. With it, the first one gets a no and tells its job to stop.
- A process never takes a job for a person it still works for, whatever the database says. It also remembers which jobs it has started. When the database offers one of them again, it does not run a second time. It fails, and the log says that the database has lost something.
- Right before a job starts, the process gives one more sign of life, and starts the job only after a yes. A handler can ask the same before each call of upstream, with `hold.confirm()`. A yes that took longer than 10 seconds to arrive, by a clock that nobody can set, does not count.

**A database that does not answer.** Every call gets 10 seconds. After that the log says so once, and the process goes on. A claim that got no answer in time may have been saved. Its job is not started then. It fails as soon as the answer comes, or after 2 minutes without a sign of life.

**Consequences.**

- How long a person has to wait after the app has ended depends on how it ended:

  | How the app ended                                         | The person's next job can start       |
  | --------------------------------------------------------- | ------------------------------------- |
  | It was told to stop, and the job ended within 6.5 seconds | As soon as the app is back            |
  | It was told to stop, and the job took longer              | About 2 minutes after the app is back |
  | It crashed or was killed                                  | About 2 minutes after the app is back |

  In the last two cases the job shows as running until then. Other people's jobs start at once.

- A job is claimed once and never goes back to the queue. So a job whose claim was cut off fails without having run, and the person has to start it again.
- A handler that takes no notice of being told to stop keeps its person locked for as long as it runs. It gives up its place, so other people's jobs go on, and the log says so. Only starting the app again ends that.
- All processes on one database have to use the same interval.

**What remains.** Upstream's own lock on the person's folder is the last protection in these cases. It covers one call of upstream, not a whole job. So two calls never write at the same moment, but one job can find what another has just written. A job that sends therefore has to compare what waits with what was approved before each batch (#166).

- **A process that is frozen for more than 2 minutes and then goes on,** for example by `docker pause`, beside a second process on the same database. It cannot be told from one that is gone. A call of upstream that was going on is continued. No new one is started, because `confirm()` answers no.
- **A job that ignores being told to stop,** in a process that cannot reach the database for more than 2 minutes, beside a second process.
- **Only the app is killed, and upstream goes on by itself.** This needs no second process. It was tried with the pinned release and the fake mail server: after the app was killed, 7 more letters went out in about 16 seconds. The next job, started within that time, was refused by upstream's lock. No letter went twice. In a container where the app is the first process it cannot happen, because everything ends with that process. Elsewhere the launcher of the sandbox should end upstream together with the app (#246).
- **The database loses changes that it had confirmed.** One process alone does not run a job twice then, unless it is also started again. A second process can start the job again. The first one learns that within 15 seconds, or before its next call of upstream. Which settings of Postgres prevent it is in [the design, Packaging](../../design.md#packaging). A server that was killed right after a claim had kept it with the default settings in 3 of 3 tries. With `synchronous_commit = off` the claim was lost in 1 of 3 tries here, and in 5 of 5 in the review of #245.

**Alternatives considered.**

- **A time in the row until which the job is held.** Shorter to write, but a clock that is wrong or set would free a person too early or never.
- **A lock of the operating system or of a Postgres session,** as the start of the app uses. It would free the person at once after a crash. But a Postgres session can end while the process and its job go on, and SQLite would need a second lock file for each job.
- **Marking all running jobs as failed at the start.** Right for one process, and wrong as soon as there are two, which also happens for a moment when a container is replaced.
