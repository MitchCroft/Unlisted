# 0041. Practice mode is one row in the real database, and every claim of a job asks for it

**Status:** accepted, 2 Jan 2027 (#371, part 1 of 5). The plan for practice mode and its two choices are the owner's. **Nobody can switch it on yet.**

**The problem.** In practice mode the whole app will work on a copy, and nothing leaves it. Something has to say whether it is on, for every process that uses the real database. If one of them goes by an old answer, a real letter goes out while everybody believes that they practise.

**Decision.** The table `practice_mode` of the real database has one row while practice mode is on, and none while it is off. The row has a random id for this round, since when it is on, and whether this is the real database or the copy. [The design](../../design.md#practice-mode) says what holds while it is on.

## Ways that were left out

| Way                                                 | Why not                                                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| A setting of the environment                        | Two processes could have different ones, and an admin could not change it in the app                                   |
| A file in the data folder                           | It cannot be changed in one step with the sessions and the audit trail, and a backup of the database would not have it |
| The worker asks before it claims a job              | Somebody can switch it on between the question and the claim                                                           |
| One column that is always there, with "on" or "off" | An old database, a new one and a damaged one would look alike. Now a row that cannot be read is never taken for "off"  |

## How it holds

- **The claim asks in its own statement** (`nextInTurn`). Any row stops it, whatever its number: also a damaged one, a second one and that of a copy. The try whether the database still saves (`tryToSave`) goes by the same turn, so it says no then.
- **Neither can slip past the other.** SQLite lets only one process write at a time. On Postgres, switching on locks the table of jobs against claims. A claim that had begun is finished first, and then its job is found and the switch is refused. A claim that comes later waits, and then finds the row. This was tried with two processes on Postgres 16 and on one SQLite file, and with a pooler's other isolation level.
- **Each switch is one step:** the row, the end of every session and the audit entry, or nothing. On Postgres it takes its turn with the changes of accounts, so that the two never wait for each other for ever. A sign-in that has only just begun is finished first, and then ends like every other session.
- **Switching on is refused while any job waits or runs.** The second of two admins hears that it is on already, and changes nothing.
- **Switching off names the round.** So a late or repeated call for an older round changes nothing. It cannot switch off a copy, which would look like the real database without its row.
- **Of the copy, only sign-ins come into the real audit trail,** also refused ones, each by its own id, so a second try adds none twice. They keep the time that they have in the copy, and only those from the start of the round until now count: an entry cannot be corrected later, and Postgres cannot store every time. So a sign-in is also left out when the clock of the computer was set back during the round. Whoever can write to the files can change a copy, so each is checked like a new entry. Anything else is left out and counted, because no entry of a damaged copy may keep anybody from switching it off.
- **Every start reads the row before anything else.** It stops with [PRACTICE-01](../../wiki/troubleshooting.md#practice-01-practice-mode-is-on-and-this-version-of-unlisted-cannot-practise) when it is on, with PRACTICE-02 when nobody can tell, and with PRACTICE-03 when this is the copy. Nothing of a damaged value is in the log, only the name of its column.
- **An older version does not know the row,** and would send while it is on. It does not start on a database with this migration (START-16).
- **Nobody can switch it on yet.** `packages/db` gives the server only `PracticeLook`, which can only read. A test fails when any other file of the app names the switch, the table or its audit entries.

## What it costs

- Until part 4 is in, somebody who writes the row by hand has an app that does not start.
- The queue of the copy needs a condition of its own in part 4. The one here stops the jobs of every database that has a row.
- A backup that was made while it was on has the row too. So has the copy that the app makes before a migration, if it was on then.
- The command for a new password (`way-back`) does not ask for the row yet. Part 5 has to decide what it does while practice mode is on.
