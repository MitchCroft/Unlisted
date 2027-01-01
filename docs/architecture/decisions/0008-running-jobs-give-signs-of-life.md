# 0008. The database locks a person, and running jobs give signs of life

**Status:** accepted, 29 Dec 2026. That a job which was cut off is marked as failed and not repeated is the owner's decision (#12), and so is the wait of about 2 minutes after a crash ([comment on #245](https://github.com/MitchCroft/Unlisted/pull/245#issuecomment-8186958679)).

**Decision.** The lock of isolation rule 4 is a unique index in the database: one job in the state `running` per person. While a job runs, its process adds one to a counter in the job's row every 15 seconds. Another process that sees the same number in 8 looks, 15 seconds apart, takes the job for abandoned and marks it as failed. That frees the person. Each start of a job gets a random mark, and a process gives signs of life and saves the end only for the start with its own mark.

**Why the lock is in the database.** It holds against every process that uses the database, whatever the code does. Finding the next job and marking it is one statement, and on Postgres a job that another process is just claiming is skipped.

**Why a counter.** A process that starts has to tell a job that was cut off from one that another process still runs. Marking every running job as failed at the start would be wrong for the second kind, and the person's next job would start beside the first.

- No times are compared. The clocks of two processes can differ, and be set. Each process counts its own looks, spaced by a timer that nobody can set. For the same reason the order of the queue is a counter and not the time a job was queued.
- A process that has had no confirmed sign of life for 1 minute tells its job to stop. That is well before the 2 minutes after which another process may take over. The minute starts when a call is sent, so an answer that comes late counts as late.
- A job without any sign of life has not begun, because one is saved right before it starts. So the record can say of a job that was cut off whether it is certain that nothing was sent ([0023](0023-why-a-job-failed.md)).
- The same rule covers a crash at any point after the claim, a claim whose answer was lost, and an end that could not be saved.

**Why a mark, and why ask again.** The index can refuse only what the database knows. It does not know of a job that goes on in a process that was frozen, or whose start it has lost, for example after a failover to a server that was behind.

- Without a mark, the first process would give its signs of life for the second start of the same job, and neither would notice the other. With it, the first one gets a no and tells its job to stop.
- A process never takes a job for a person it still works for, whatever the database says. It also remembers which jobs it has started. When the database offers one of them again, it does not run a second time. It fails, and the log says that the database has lost something.
- Right before a job starts, the process gives one more sign of life, and starts the job only after a yes. A handler can ask the same before each call of upstream, with `hold.confirm()`. A yes that took longer than 10 seconds to arrive, by a clock that nobody can set, does not count.

**A database that does not answer.** The case to prepare for is a database that answers what only reads and holds up every change. So does Postgres while the standby server that it has to wait for is away.

- Every call gets 10 seconds. After that the log says so once, and the process goes on. The call keeps its connection until it is answered, or until the limit of 60 seconds for each Postgres query closes that connection ([0006](0006-database-drizzle.md), #270). A change that was cut off in this way may have been saved.
- The queue never has more than three calls without an answer, and one more that tells people of failed jobs ([0023](0023-why-a-job-failed.md)). The app has ten connections to Postgres, so the rest of it goes on. When three are out, the next call waits up to 10 seconds for its turn, and is then not sent. A claim that is still waiting when the app stops is not sent either, so its job stays in the queue.
- A claim that got no answer keeps one of the two places for running jobs. When the answer comes, the job starts, however late that is: before each start the process asks whether the job is still its own. It does not start beside an earlier job of the same person that still goes on in this process.
- A claim without an answer costs a job. The claim may have been saved, so the job must not start again, and it fails without having run. So after such a claim the next one comes only when the database has saved a small change that costs nothing (#342). The same holds after a job was told to stop because its signs of life were not confirmed, since it frees a place in the middle of an outage. The app writes the job that is next in the queue once more, exactly as it is.
  - A call that only reads shows too little, because it is answered in an outage like this one. Postgres waits for its standby server also when a row is written with the same values, because a new version of the row is written. When no job can start, there is nothing to write and nothing to claim, so the app does nothing.
  - An outage costs each process 2 waiting jobs at most, however long it lasts. The other jobs keep waiting, and start within about a minute after the database saves changes again.
  - Such a try without an answer keeps one of the two places for running jobs, like a claim does. So a job that runs always finds one of the three calls free. On Postgres a job that is being written is skipped by other claims, as if it was being claimed.
  - After a claim without an answer the process also waits 10 seconds, then twice as long each time, up to 5 minutes, until a claim has returned a job. That is for a database that answers the small change in time, but each claim too late. There each claim still costs a job: up to 6 in the first 10 minutes, and then about 12 an hour.
- The check of the right to manage the person asks three questions, so it gets 30 seconds. If that is not enough, it is tried once more, and then the job fails. It is not tried for longer, because each try without an answer keeps one of the three calls, and a job that runs needs one for its signs of life.
- After 5 minutes in which some of the queue's work has failed each time, the log says so as an error, and names that work. It advises to start the app again only when no job is running, because that would cut the job off, and when no job waits for its end to be saved, because that would be lost.

**A row that is damaged.** SQLite stores text in a column for numbers. One such row must not stop the queue.

- Counters that the app cannot have reached are read as -1. So the order of new jobs stays right, and other people's jobs are listed.
- A job whose record cannot be read back after the claim is marked as failed at once. The log names the job and the column.
- An id or a mark of a running job that is not plain text is read as the hexadecimal digits of its bytes. So the app that runs the job is told that it is not its own any more, and the job ends as failed like any other that was cut off.

**Consequences.**

- How long a person has to wait after the app has ended depends on how it ended:

  | How the app ended                                         | The person's next job can start       |
  | --------------------------------------------------------- | ------------------------------------- |
  | It was told to stop, and the job ended within 6.5 seconds | As soon as the app is back            |
  | It was told to stop, and the job took longer              | About 2 minutes after the app is back |
  | It crashed or was killed                                  | About 2 minutes after the app is back |

  In the last two cases the job shows as running until then. Other people's jobs start at once.

- A job is claimed once and never goes back to the queue. So a job whose claim was cut off, or whose start the database does not confirm within a minute, fails without having run, and the person has to start it again.
- Two claims whose answers never come stop new starts, and three such calls of any kind stop the whole queue, until the limit for each query cuts them off after 60 seconds. Then the queue goes on by itself. A job that was running may have been told to stop by then, because it had no confirmed sign of life for a minute.
- What the limit cuts off does no harm. A sign of life that was saved without the app knowing only makes other processes wait a little longer. An end is saved again until the database answers. A claim is taken for abandoned after 2 minutes, and its job counts as failed.
- A handler that takes no notice of being told to stop keeps its person locked for as long as it runs. It gives up its place, so other people's jobs go on, and the log says so. Only starting the app again ends that.
- All processes on one database have to use the same interval.

**What remains.** Upstream's own lock on the person's folder is the last protection in these cases. It covers one call of upstream, not a whole job. So two calls never write at the same moment, but one job can find what another has just written. A job that sends therefore has to compare what waits with what was approved before each batch (#166).

- **A process that is frozen for more than 2 minutes and then goes on,** for example by `docker pause`, beside a second process on the same database. It cannot be told from one that is gone. A call of upstream that was going on is continued. No new one is started, because `confirm()` answers no.
- **A job that ignores being told to stop,** in a process that cannot reach the database for more than 2 minutes, beside a second process. The same can happen when the job's row in SQLite is damaged, because the second process then marks the job as failed and can start the person's next one.
- **Only the app is killed, and upstream goes on by itself.** This needs no second process. It was tried with the pinned release and the fake mail server: after the app was killed, 7 more letters went out in about 16 seconds. The next job, started within that time, was refused by upstream's lock. No letter went twice. In a container where the app is the first process it cannot happen, because everything ends with that process. Elsewhere the launcher of the sandbox should end upstream together with the app (#246).
- **The database loses changes that it had confirmed,** so that a job which was started waits again. One process alone knows what it has started, and does not run it twice. After it was started again it does not know that any more, and runs the job a second time. That also needs no second process. With a second process, that one can start the job again at once. The first one learns that within 15 seconds, or before its next call of upstream. Until then the calls of both can overlap. When the loss comes in the moment between the yes and the call, that one call is still made. Which settings of Postgres prevent it is in [the design, Packaging](../../design.md#packaging). A server that was killed right after a claim had kept it with the default settings in 3 of 3 tries. With `synchronous_commit = off` the claim was lost in 1 of 3 tries here, and in 5 of 5 in the review of #245.

**Alternatives considered.**

- **A time in the row until which the job is held.** Shorter to write, but a clock that is wrong or set would free a person too early or never.
- **A lock of the operating system or of a Postgres session,** as the start of the app uses. It would free the person at once after a crash. But a Postgres session can end while the process and its job go on, and SQLite would need a second lock file for each job.
- **Marking all running jobs as failed at the start.** Right for one process, and wrong as soon as there are two, which also happens for a moment when a container is replaced.
