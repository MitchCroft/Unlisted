# 0015. An audit entry never changes, and stays unless there is a limit

**Status:** accepted, 31 Dec 2026 (#81, #423). The owner chose two of the options of that issue together: the database refuses to change an entry and allows to delete one, and the app has only "add", "read" and "remove what is older than". In #423 the owner decided that entries stay unless whoever runs the app sets a limit.

**Decision.** `audit_event` has one row for each thing that somebody did. A row is never changed: triggers in both databases refuse it, whatever part of the app asks. `AuditRepository` can add entries, read them and remove old ones, and no method changes one.

**What this protects against.** Mistakes in the app: a later feature, a repair or an upgrade that changes entries without meaning to. It does **not** protect against whoever has the database file, the login to the database, or can run code inside the app. They can take the triggers away, or delete entries and add others. The trail is no proof against the operator, and the app must never say that it is.

**What the database refuses:**

| Way to change an entry                                                                   | SQLite                                  | Postgres                                |
| ---------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------- |
| `UPDATE` in any form, also one that changes nothing                                      | Refused (`audit_event_not_changed`)     | Refused (`audit_event_not_changed`)     |
| Adding it again with the same id: `INSERT OR REPLACE`, `REPLACE`, `ON CONFLICT … UPDATE` | Refused (`audit_event_not_replaced`)    | Refused, by the primary key or as above |
| `MERGE`                                                                                  | Does not exist                          | Refused                                 |
| `TRUNCATE`, which removes all entries without a look at them                             | Does not exist                          | Refused (`audit_event_not_emptied`)     |
| Any of these, also when a session has set its replication role                           | Does not exist                          | Refused                                 |
| A person or an account is deleted, or an id there changes                                | Nothing points from an entry to a table | The same                                |
| `DELETE`                                                                                 | Allowed, for a limit                    | Allowed, for a limit                    |

A `DELETE` says nothing about how old an entry is, and one without a condition removes them all. So a mistake there can still remove new entries, and nothing shows afterwards that they are missing.

**What is still there says what it always said. While the triggers are there, this has two exceptions:**

- An entry is deleted, and another one is added with the same id. The database cannot know that there was one before. The app has no code that does this: each entry gets a new random id.
- A later migration gives a column another type, or drops one. That changes what is stored, and no trigger notices it (see "For later migrations").

**When a person or an account is deleted,** the entry stays as it is. It has no foreign key, so nothing changes it. It names both by their random ids, which then lead nowhere: it says that somebody did something to somebody. What has to be known for as long as the person is there, such as a consent, has a table of its own (decision 0010) and is never only here, because there can be a limit.

**What an entry may hold.** It cannot be corrected, and it outlives the person. So it has no free text. One list in the core package, `AUDIT_ACTIONS`, has every action with exactly the details that belong to it. `checkAuditEntry` refuses any other action, and any detail that is missing, too many or of another form. A detail is one of these:

- one of a few words, which the list names;
- a random id of the app;
- upstream's reference of a request, such as `req-549c0580`;
- a whole number up to 100,000, which is too small for a phone number or a day;
- yes or no.

The ids of the entry, the person and the account must have the form of the app's own ids too: random, version 4.

So nothing that somebody typed fits anywhere, also not a first name or a password in small letters, which look like a fixed word. The error repeats none of it. What the check cannot know is whether an id or a number is the right one: the tests of each feature have to show that (#73, #164, #171, #178, #183).

**A new action** gets a line in the list, in the pull request of the feature that writes it. The list has what the design names and what the issues of phase 1 ask for, among them accounts that are added, disabled or enabled, new passwords, and who gave or took the admin's right to or from which account (#73). Later ones, such as those of #354, #371 and #428, come with their features. An entry has at most 10 details, which a test checks. None of them can be left out. So a refused login is one of two actions: `login-refused-to-account` names the account that was meant, and `login-refused` is for all others. Neither says who tried, because nobody knows. An action that was written once keeps its name, because old entries keep theirs. So `login` stays on the list for old entries, and since #437 a new one is `login-with-password` or `login-with-service`. Reading an entry does not ask the list, so one from another version of the app is still read. A page cannot know what in it may be shown, so it gets a general line there (`showEntry`, #437).

**Reading in pages** (#437). `page` gives the entries about a person, or those of an account, the newest first. Those of an account are about no person, and name it as who did something or in `details.account`. The next page begins after an entry, which is looked up among those of the same person or account, and the order is the time and then the id. So each entry comes once, also among many of the same moment and while others are written, and an id of somebody else is as good as a made-up one. A page number would show some twice when new ones come. With 20,000 entries a page took up to 16 ms on Postgres 16 and up to 10 ms on SQLite, and the count for the admins up to 41 ms, so there is no index for it. The page of an account reads the entries about no person, or all of them, until it has enough.

**The time of an entry** comes from the clock of the app inside the repository. No caller can choose it, with one exception: sign-ins during practice mode come over from its copy with the time that they have there, if it is from that time ([decision 0041](0041-the-switch-of-practice-mode.md)). Refused sign-ins are written down when the time in which they are counted is over, which is up to an hour after the first one. `minutes` in the details says how long that was, so `triedAt` has the time of the first try, at most a minute early. The entry does not say when the last one was.

**Entries stay by default.** They hold only what was done in the app. Letters and replies are kept elsewhere, with rules of their own (decisions 0011 and 0013). An entry takes about 340 bytes in SQLite, with its places in the indexes: 20,000 entries took 7 MB. So nobody needs a limit for lack of room, as long as nobody can make the app write entries without end (see "Consequences").

**A limit is for whoever runs the app** (#423), with the environment variable `AUDIT_KEPT_FOR_DAYS`. Left out or empty, it is no limit, and nothing even asks for old entries. Any other value than a whole number of days from 7 to 36,500 stops the start ([START-38](../../wiki/troubleshooting.md#start-38-audit_kept_for_days-is-not-a-number-of-days-that-unlisted-can-use)), because a guess could remove what does not come back. An admin cannot set one inside the app, because that could remove the traces of what they did.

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

- drizzle-kit knows no triggers. A migration that makes `audit_event` anew, as it does on SQLite for many changes, loses both. It has to make them again, with the same statements as in `0008_audit_event_not_changed.sql`, also the one that makes them count in every session of Postgres. A test tries every way in the table above on the newest version, and fails if one of them works.
- A migration that gives a column of `audit_event` another type, or drops one, changes what the entries say, and no trigger refuses it. Do not do that. A new column that may be empty does no harm. A test upgrades an entry from each earlier version, and fails if it is not the same afterwards.
- A migration that has to change entries itself, for example to fill a new column, takes the trigger away first and makes it again in the same step. Better is a column that may be empty.

**Consequences.**

- Accounts and sign-ins write entries (#73, #74). The other features add theirs. With a limit, the app removes old ones at each start and once a day (`DailyLook` in the server, #423).
- The number in an entry cannot grow. What is counted, such as repeated failed sign-ins (#73), gets its entry when the stretch of time is over. One entry for each try would let somebody who tries passwords fill the database.
- Entries that somebody should not see any more, for example after a wrong use of a detail, can only be deleted.
- An entry has about the same size whatever is in it, because the list limits its details.
- `SELECT` with a lock, copies, backups and `pg_dump` work as before. A backup brings back the entries that were removed since.
- A copy of Postgres that is read back with `--disable-triggers` leaves both triggers there, and they refuse as usual, but no more in a session that has set its replication role. A whole copy keeps that too.

**Alternatives considered.**

- **A check of the form of each word alone,** without a list. The app passwords of some mail providers are 16 small letters, and a first name in small letters looks like a fixed word too. Both would have got in.
- **A limit of 12 months by default,** as for the texts of replies. The entries hold no text, so there is little reason to give up the traces.
- **Refusing also to delete what is newer than the limit** (option 2 of #81). The trigger would have to know the setting, so a change of the setting would mean a change of stored data. The owner chose against it. A fixed week, counted from the newest entry, would need no setting and could be added later.
- **Only these methods, without triggers** (option 3 alone). Any other code with a connection could still change an entry.
- **The triggers alone** (option 1 alone). Each feature would write its own query, and each could make its own mistake when it removes entries.
- **A chain of hashes, so that a gap or a change shows.** It would also show what the operator did, as long as they do not make the chain anew. But removing old entries cuts such a chain, and nobody asked for proof against the operator.
- **Counting from the clock, with a table for a note of the last look.** It needs a new table for one value, and a computer that falls back to an older time at each start would never remove anything.
