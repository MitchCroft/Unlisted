# 0015. An audit entry never changes, and stays unless there is a limit

**Status:** accepted, 31 Dec 2026 (#81, #423). The owner chose two of the options of that issue together: the database refuses to change an entry and allows to delete one, and the app has only "add", "read" and "remove what is older than". In #423 the owner decided that entries stay unless whoever runs the app sets a limit.

**Decision.** `audit_event` has one row for each thing that somebody did. A row is never changed: triggers in both databases refuse it, whatever part of the app asks. `AuditRepository` has three methods, and none changes an entry.

**What this protects against.** Mistakes in the app: a later feature, a repair or an upgrade that changes entries without meaning to. It does **not** protect against whoever has the database file, the login to the database, or can run code inside the app. They can take the triggers away, or delete entries and add others. The trail is no proof against the operator, and the app must never say that it is.

**What the database refuses:**

| Way to change an entry                                                                   | SQLite                                  | Postgres                                |
| ---------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------- |
| `UPDATE` in any form, also one that changes nothing                                      | Refused (`audit_event_not_changed`)     | Refused (`audit_event_not_changed`)     |
| Adding it again with the same id: `INSERT OR REPLACE`, `REPLACE`, `ON CONFLICT … UPDATE` | Refused (`audit_event_not_replaced`)    | Refused, by the primary key or as above |
| `MERGE`                                                                                  | Does not exist                          | Refused                                 |
| `TRUNCATE`, which removes all entries without a look at them                             | Does not exist                          | Refused (`audit_event_not_emptied`)     |
| A person or an account is deleted, or an id there changes                                | Nothing points from an entry to a table | The same                                |
| `DELETE`                                                                                 | Allowed, for a limit                    | Allowed, for a limit                    |

A delete says nothing about how old an entry is: a mistake there can still remove a new one. Nothing shows afterwards that it is missing. But what is still there says what it always said.

**When a person or an account is deleted,** the entry stays as it is. It has no foreign key, so nothing changes it. It names both by their random ids, which then lead nowhere: it says that somebody did something to somebody. What has to be known for as long as the person is there, such as a consent, has a table of its own (decision 0010) and is never only here, because there can be a limit.

**What an entry may hold.** It cannot be corrected, and it outlives the person. So it has no free text. `checkAuditEntry` allows a fixed word for what was done, and details with names such as `keptForDays` whose values are:

- a fixed word in small letters, such as `wrong_password`, or upstream's reference of a request;
- a random id of the app;
- a whole number up to 100,000, which is too small for a phone number or a day;
- yes or no.

So a name, a mail address, the address of a computer, a day, a sentence and most passwords are refused, and the error repeats none of it. The check knows only the form: a first name in small letters looks like a fixed word. What writes entries must never put there what somebody typed, and its tests have to show that (#164, #171, #178, #183).

**The time of an entry** comes from the clock of the app inside the repository. No caller can choose it.

**Entries stay by default.** They hold only what was done in the app. Letters and replies are kept elsewhere, with rules of their own (decisions 0011 and 0013). An entry takes about 340 bytes in SQLite, with its places in the indexes: 20,000 entries took 7 MB. So nobody needs a limit for lack of room, as long as nobody can make the app write entries without end (see "Consequences").

**A limit is for whoever runs the app** (#423), with an environment variable. An admin cannot set one inside the app, because that could remove the traces of what they did.

**When an entry goes, if there is a limit.** `removeOlderThan(days)` takes 7 to 36,500 whole days, the same as for the texts of replies, and refuses anything else. It removes entries of everybody, because the trail as a whole has an age and not a person.

Deleting cannot be undone, and the clock of a computer can be wrong by years ([decision 0013](0013-stored-replies.md)). A reply gets a note that an earlier look found it old too. An audit entry takes no note, because nothing in it can change. Here the trail itself is the witness, so the days do not count back from the clock:

1. Take the newest entry that is at least 3 days older than the clock.
2. From there, take the newest one that is at least 3 days older again.
3. Remove what is older than that one by more than the chosen days.

A clock that jumps ahead finds the same two entries as before.

| What happens                                                                                                                                   | When an entry goes, with a limit                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Something is written every few days                                                                                                            | At the first look about a week after its time is over                                    |
| The app is hardly used                                                                                                                         | Later. If something is written once a month, up to about two months after its time       |
| Nobody uses the app                                                                                                                            | Not before somebody does                                                                 |
| The clock is years ahead at a look, and perhaps entries are written with it, for less than 3 days                                              | Not because of that, also when it happens once more at a later wrong time                |
| Entries are written with a clock that is far ahead, on two days at least 3 days apart, and there is a look 3 days or more after the second one | Too early                                                                                |
| The clock is behind at a look                                                                                                                  | Later, or not at that look                                                               |
| An entry is written while the clock is ahead                                                                                                   | Later, by as much as the clock was ahead                                                 |
| An entry is written while the clock is behind                                                                                                  | Earlier, by as much as the clock was behind                                              |
| An entry is written while the clock is at a time before 2026                                                                                   | Never. Nobody can tell how old it is, and to delete a new one would be the worse mistake |

**For later migrations.**

- drizzle-kit knows no triggers. A migration that makes `audit_event` anew, as it does on SQLite for many changes, loses both. It has to make them again, with the same statements as in `0008_audit_event_not_changed.sql`. A test tries every way in the table above on the newest version, and fails if one of them works.
- A migration that has to change entries itself, for example to fill a new column, takes the trigger away first and makes it again in the same step. Better is a column that may be empty.

**Consequences.**

- Nothing writes or removes entries yet. The features do the first, and #423 the second.
- The number in an entry cannot grow. What is counted, such as repeated failed sign-ins (#73), gets its entry when the stretch of time is over. One entry for each try would let somebody who tries passwords fill the database.
- Entries that somebody should not see any more, for example after a wrong use of a detail, can only be deleted.
- `SELECT` with a lock, copies, backups and `pg_dump` work as before. A backup brings back the entries that were removed since.

**Alternatives considered.**

- **A limit of 12 months by default,** as for the texts of replies. The entries hold no text, so there is little reason to give up the traces.
- **Refusing also to delete what is newer than the limit** (option 2 of #81). The trigger would have to know the setting, so a change of the setting would mean a change of stored data. The owner chose against it. A fixed week, counted from the newest entry, would need no setting and could be added later.
- **Only the three methods, without triggers** (option 3 alone). Any other code with a connection could still change an entry.
- **The triggers alone** (option 1 alone). Each feature would write its own query, and each could make its own mistake when it removes entries.
- **A chain of hashes, so that a gap or a change shows.** It would also show what the operator did, as long as they do not make the chain anew. But removing old entries cuts such a chain, and nobody asked for proof against the operator.
- **Counting from the clock, with a table for a note of the last look.** It needs a new table for one value, and a computer that falls back to an older time at each start would never remove anything.
