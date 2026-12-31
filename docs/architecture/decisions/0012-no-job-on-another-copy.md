# 0012. No job starts on another copy of a person's folder

**Status:** accepted, 30 Dec 2026 (#239). The owner chose to stop the jobs until an operator decides (option A in the issue).

**Decision.** Each person has a folder in which upstream records what was sent for them. The app remembers how the last job left that record. Before the next job it compares the two. If they differ, the job fails before upstream starts, and so does every other job of that person. Nothing in the folder changes, and other people's jobs run. This ends when the newest copy is back, or when an admin says "use what is there".

`RecordCheck` in `packages/core/src/record-check` does this. `guard` puts it around the handlers of the jobs and the queue, so neither the runner nor a handler has to know of it.

**Why.** In an older copy, companies that were written to since look as if they were not. Upstream would write to them again. A copy can also lack somebody's wish to leave a company out, or have the details from before they moved. Both were seen on the pinned release.

**What is remembered.** The column `read_model.fingerprint` holds one of these. No migration was needed: nothing had used the column yet.

| Value                       | Meaning                                                                            | What may start a job               |
| --------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| nothing                     | No job has left a record. The person is new.                                       | A folder without a record          |
| `left:<fingerprint>`        | The last job left this record. The fingerprint is a SHA-256 sum of the whole file. | A record with the same fingerprint |
| `job:<job>[:<fingerprint>]` | This job is running, or was cut off. The fingerprint is from before it.            | Nothing                            |

A job may start only by changing the value to its own, and only from the value that was compared. So of two processes one gets it. When the job ends, also when it failed, the value becomes what the job left.

**What a job left is read right after upstream, without the database.** The gateway reads the record right before and right after each call of upstream, and tells `RunRecords`. The fingerprint after the last call is what the job left. Whatever the job does then can take as long as it likes, such as waiting for the database: a copy that is put there meanwhile has another fingerprint. A call is not made when the record is not the one that the job began with or that the call before it left.

**The folder is checked each time all the same.** Every one of these looks goes through `PersonFolders.open`, which checks on the disk that the folder and those above it are there, are no links, belong to the app and cannot be changed by others (isolation rule 1). Only the question to the database is left out, whether this person's folder was made. The gateway asks it at the start of each piece of work, and the answer yes stays true for as long as the person exists. If the database has not said so to this process, it is asked. When a person is deleted, their folder goes too, so nothing is found there.

**It is saved right before the end of the job.** `guard` also goes around the queue that the runner gets. The runner tries every 2 seconds until the database has taken both. It counts the job as ended by then: the job keeps its result and is not told to stop, however long that takes. Only this person's next job waits.

**Why the job is noted at its start.** Between the end of upstream and the saving of the new value, the app can be cut off. With only the value from before the job, that would show as a difference in most cases, but not in two: when the job had changed nothing yet, and when somebody then puts back a backup from right before the job. In the second case letters that went would go again. With the job noted, a job that was cut off always stops the person.

**What can happen to a job, step by step.** Each row has a test.

| What happens                                                                                                                                            | This job                                         | The person's next job                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- |
| Another copy is put there before upstream is called, or between two calls                                                                               | Fails, and that call is not made                 | Does not start                                                          |
| It is put there after the last call: while the job does something else, while its end waits to be saved, or later                                       | Ends as it would                                 | Does not start                                                          |
| The database is away or slow at the end of the job                                                                                                      | Ends as it would, once that can be saved         | Waits for that, and starts                                              |
| Both: the database is away, and another copy is put there before it is back                                                                             | Ends as it would, once that can be saved         | Does not start                                                          |
| The database is away at the start of the job, or its answer is lost                                                                                     | Fails without having called upstream             | Starts                                                                  |
| The app stops while upstream is at work, or before it is saved how the job left the record. The database may be away, and another copy may be put there | Counts as failed about 2 minutes after the start | Does not start until an admin has decided                               |
| The app stops after that is saved, and before the end of the job is                                                                                     | Counts as failed about 2 minutes after the start | Starts                                                                  |
| Another process of the app takes the job for abandoned, because this one has had no database for 2 minutes                                              | Counts as failed                                 | Does not start until this process has saved how the job left the record |
| The folder or the record is gone, or cannot be read, and the look right after a call finds that                                                         | Makes no more calls                              | Does not start until an admin has decided                               |
| The same, and the look right before a call finds it                                                                                                     | Fails, and that call is not made                 | Starts as soon as it is back                                            |
| The same, after the last look                                                                                                                           | Ends as it would                                 | Starts as soon as it is back                                            |
| The app goes on, and the job is told to stop, or upstream crashes or takes too long                                                                     | Counts as failed                                 | Starts                                                                  |
| A mailbox check leaves a record that cannot be used, and the app puts back the one from before it ([decision 0016](0016-record-put-back.md))            | Ends, and says so                                | Starts                                                                  |
| The person is deleted during the job                                                                                                                    | Is deleted with the person                       | There is none                                                           |

**A call that is not made counts as one that was not made.** Sending and reading mail give most failures as a result, and that has to be right here too. Refused before the first letter, sending throws the reason, because nothing was tried. Refused later, the result has all that went until then and says that nothing else can have gone (`mayHaveGone: 'none'`). Reading throws the reason when the mailbox was not opened. What a call did is told from the record that the look right after it saw. A copy that is put there a moment later does not change it.

**A record that the database knows nothing of** also stops the person. That happens when the database is older than the folder, or was made again. Nobody can tell from such a record whether it is the newest one.

**What the log says.** One entry of the level error for each problem of a person, and none again until a job has started or the problem is another one. It names the person by id only.

| Problem   | When                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `lost`    | There is no record, although there was one                                                             |
| `older`   | Something that the app saw before is not in it ([decision 0011](0011-stored-requests.md) has the rule) |
| `other`   | It is another one, and the app cannot tell in what way                                                 |
| `cut-off` | The last job was cut off                                                                               |
| `unknown` | There is a record, and the database knows nothing of it                                                |
| `damaged` | The value in the database is damaged                                                                   |

The rule of decision 0011 only chooses these words. Whether a job starts depends on the fingerprint alone.

**"Use what is there".** `useWhatIsThere` is for admins only. It needs the fingerprint that `look` showed, so nobody agrees to a folder that has changed since. It replaces the stored requests by what is in the folder and keeps the letters that went. Then jobs run again. The entry in the audit trail (who, for whom, which of the problems above) is saved in one step with it.

- It is refused while a job of the person waits or runs. Those that wait fail by themselves within seconds. So no approval from before is left when the folder is accepted. Every later send needs an approval of the letters that wait then (#178).
- It also works when the record is gone. The person then starts again from nothing, and every company is written to again. The screen says so and asks twice, and the route refuses a request without a fingerprint that does not say `fromNothing`.
- The screen says that a copy lets the work go on by itself only for `lost`, `older`, `other` and a folder that cannot be read. For `cut-off`, `unknown` and `damaged` no copy is let through, so there it is the last step in any case. For `cut-off` it warns of a copy from before that job, which does not know what the job sent.

**Who is told.** `HoldMessages` gives every active admin one message (`work_on_hold`) when a job is refused, when the folder cannot be read, or when a job is what lost the record. Whether they were told is in the database: the stored event of that kind stays open until a job starts again or an admin says "use what is there". So a restart gives no second message, and the next stop is a new one. While nobody could be told, because there is no admin or the message was not saved, `EventRepository.holdOf` says nothing, the log has it under RECORD-02, and each refused job tries it again.

**One older record is put back by the app itself:** the one from right before a mailbox check, when the check has left one that cannot be used. The app itself sends no letter between the two, and it puts nothing back when something else has saved the record in between. [Decision 0016](0016-record-put-back.md) has the rules, and one rare case that the owner has accepted.

**What this does not see.** Both are in the list of what to look at again (#384).

- An older copy that is put in place while upstream is at work on a call, or in the few milliseconds between the look before a call and the call. Upstream opens the file itself. The app has to be stopped before a folder is replaced, and the guide to restoring has to say so (#26).
- A backup of the database and the folder from the same moment. The two match, and nothing in them tells that something went later.

**Consequences.**

- Everything that calls upstream for a person has to be a guarded job. Outside one, the gateway makes no call. What changes the folder in another way stops the person. The same goes for an operator who runs upstream by hand in that folder.
- The gateway and `RecordCheck` need the same `RunRecords`, and the runner needs the queue that `guard` returns. If one of these is forgotten, no letter goes twice: upstream is not called, or nobody gets a second job. The log then names `OutsideGuardedJobError` and what is wrong. For a record that is another one, it is `RecordReplacedError`.
- After a crash or a power cut, everybody whose job was running is stopped until an admin has decided. At most as many people as jobs run at the same time, which is two.
- The same happens when the app stops while the database is away, and the database is not back within the 6.5 seconds that the app waits for its jobs. That is so when Postgres is stopped together with the app. So Postgres has to stop after the app, and the compose file has to see to it (#23). SQLite is not affected.
- Rebuilding the stored requests belongs inside the guarded handler. `AfterJobs` does it there ([0026](0026-the-list-and-what-people-are-told.md)). It does not change what is remembered, so no order of calls can undo the check. A handler must not wait long for the database itself. The runner tells a job to stop that has had no sign of life confirmed for a minute, and such a job counts as failed.

**Alternatives considered.**

- **Stopping only when the rule of decision 0011 finds an older copy.** It does not see a copy that differs in what waits, in who is left out or in the person's details. The owner decided against it.
- **Storing only the fingerprint after each job.** It is simpler, and lets through the backup from right before a job that was cut off.
- **Accepting a job that was cut off if the record is the same as before it.** It would spare the admin a decision when nothing had happened yet. It cannot be told from that backup either.
- **Reading the record at the end of the job.** That is what the first version did. While the database was away it could not look, or it took a copy that was put there meanwhile for what the job left.
- **Pausing the person in a column of its own.** It needs a migration and a second place that has to be kept right. The comparison alone says the same, and it ends by itself when the newest copy is back.
