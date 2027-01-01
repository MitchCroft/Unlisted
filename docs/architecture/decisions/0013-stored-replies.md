# 0013. The fact that a company answered stays, and what it wrote can go

**Status:** accepted, 30 Dec 2026 (#172).

**Decision.** `reply` has one row for each answer of a company, with two parts:

- **The fact:** to which request, when the mail came, what upstream took it to mean, and when somebody first said that it is read. It stays for as long as the person does.
- **The content:** the sender, the subject and the text, whether the text is cut, and whether there was an attachment. It goes when the person switches the storing off (after a question, by the owner's decision on #172), and after the time that each person chooses: 12 months if they choose nothing (#426). It is also missing when the mail could not be fetched. The row says which of the three it was. While the switch is off, that is always the reason, also when nobody tried to fetch the mail.

**Why the fact stays.** The timeline of a company would have gaps without it, and an answer that upstream did not understand would no longer be shown as waiting although nobody had read it. Upstream's record keeps the same line in its history, so to remove it here would hide it and not delete it.

**What else stays.** "Deleted" is about the content in `reply`. These are kept as well, until the person is deleted:

- a mark for each mail that was looked at (`seen_mail`, see below);
- the app's copy of the request, in `request_view`: its state, such as "refused", the day and the meaning of each answer in `log` and `last_event`, and the reference number that the company gave, in `their_ref` and in `log`. The app copies them from upstream's record after each job;
- the letters to the company, also those that answer what it wrote;
- upstream's own record in the person's folder, which only upstream writes. It has the same about the request, the whole id of each mail that upstream has read, and a new address or the link of a form if the company named one. It goes with the folder;
- during a mailbox check, a copy of that record from right before it, beside the folder ([decision 0016](0016-record-put-back.md)). It has no text of a reply either. If the app was stopped in the middle, it stays until that person's next job.

So the day and the meaning would still be there if the row went. Only the row has the exact time and whether somebody has read the answer.

**Each mail once.** `seen_mail` has a mark for each mail that the app has looked at, also for those that are no reply. Upstream never forgets a mail that it has read, so the marks stay as well when the content is deleted. Otherwise the next look would take the same mail for a new one and store its text again. The marks belong to a person, because two people can use one mailbox. A mark is a hash of the mail's id: an id can have 100,000 characters, which no index takes, and the sender chooses it. Since #183 a mail can also have a row before anybody has looked at it (`is_done` is false), and a row whose name begins with `doubted:` says of a request that upstream doubted a mail about it. That one goes when no mail is left to look at ([0029](0029-reading-what-companies-answer.md)). A row that begins with `pasted:` stands for an answer that somebody pasted, by a hash of its request and of its words, and stays like the mark of a mail.

A look asks which mails have no mark (`notLookedAt`), fetches those, and saves replies and marks in one step (`add`). If it is cut off before that, the next look does the same work again. If two looks bring the same mail at once, the second one stores nothing. Each reply is in the answer of exactly one `add`, so nobody is told twice. A look that is cut off right after `add` has told nobody yet: #183 has to make up for that.

**Two mails with the same id.** The sender chooses the id, so two different mails can have the same one. If one look brings both, both replies are stored. They count as the same mail only if the request, the class, the sender, the subject, the text and the attachment are the same. The date is not compared, because a mail that is in two folders can have two. If only one of the two copies could be fetched, the look has to bring that one alone: a reply without its text does not say the same. If the second one comes later, `notLookedAt` says that its id is known, so nobody fetches it, and the app does not notice. Whoever reads the mailbox can see it (#169, #183).

**The switch.** Since #459 it has three positions, `person.reply_texts` ([0029](0029-reading-what-companies-answer.md)). Only `nothing` is "off" on this page. It is read in the same step in which a reply is saved, and on Postgres a save and a change of the switch take turns. So no text can be left behind by a look that began before the switch went off. The question names how many replies lose their text, and the answer counts only for that many. If one more has come since, the app asks again.

**How long each person keeps them.** `person.reply_texts_kept_for` is a number of days, from 7 to 36,500, or `NULL`: until somebody deletes them (#426). It is 365 for a new person, and was 365 for everybody at the upgrade, as it had been before. Only the owner of the person changes it, and only for them. What counts is the value at the moment of a look, for all texts that are there. So a longer time also keeps a text that is nearly over.

**The app asks whenever texts that are there are older than the new time,** and names how many. As with the switch, the answer counts only for that many, and nothing is saved before it. The time before does not matter, and a longer one can need a yes too. Somebody has a text of 200 days, says yes to 30 days, and chooses 3 months a day later. The text is still there, and 3 months are not enough for it. Without a question, the page would say that all texts are kept for 3 months, and that one would go. "Until somebody deletes them" never asks.

Unlike the switch, **the yes deletes nothing by itself.** What the question names depends on the clock, and the clock can be wrong by years. So a choice takes back every note that the last looks made, and notes the texts that it named. A look deletes them 3 days later at the earliest, as in the next part. Until then a time that is long enough saves them. After the yes, the page says that they are still there, and until which day at least (`stayUntil`). Without the 3 days, a wrong clock and one yes could delete every text at once.

**The 3 days follow the clock of the app,** as every time here does. They are no promise for a computer whose clock jumps: the texts that somebody agreed to can then go earlier, and no other text can. Two rows of the next table have that.

When nobody can tell what was chosen, nothing is deleted. What can go wrong around a choice:

| What happens                                                          | What the app does                                                                                                                                                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The value is damaged: another type, or a number outside               | No look deletes a text of that person. The log says so ([JOB-11](../../wiki/troubleshooting.md#job-11-unlisted-cannot-tell-for-how-long-it-keeps-the-texts-of-replies)). Choosing again repairs it, and asks as always |
| A look runs at the moment in which somebody chooses                   | The two take turns. On Postgres, the look leaves out a person whose row is in use, and the next one comes back to them. Once a longer time is saved, nothing goes that it keeps                                        |
| One more text is too old by the time of the answer                    | The app asks again, with the new number                                                                                                                                                                                |
| The clock is ahead at the question                                    | It names too many. They only go if looks with that clock come for 3 days or more. A look with the right clock takes the note back                                                                                      |
| The clock is behind at the question                                   | It names too few. The others go later, when they are older than what was chosen                                                                                                                                        |
| The clock is behind at the question, by 3 days or more                | As above, and the texts that it did name go at the first look with the right clock: for that look, the yes was days ago                                                                                                |
| One look right after the yes has a clock that is 3 days or more ahead | The texts that the question named go with that look. All others stay, because nothing is noted about them                                                                                                              |

**When a reply waits to be read.** Nothing stores that. `waitsToBeRead` works it out from the class and from `read_at`: the classes `unclear` and `click_link` wait, and so does any class that a later upstream release brings. That somebody has read a reply counts for everybody who sees the person, because it says that the matter is dealt with.

**What is taken from a mail.** A mail is written by strangers, so `ReplyKeeper` makes it fit first:

- At most 100,000 characters of text, which is what upstream reads, and 1,000 of the sender and the subject.
- Characters that Postgres does not store become the usual sign for an unreadable one, as in [decision 0011](0011-stored-requests.md).
- A date that cannot be right becomes the time of the look: none, one in the future, or one more than a day before the letter went. The order of the timeline would be wrong otherwise.

**When the time is over.** It counts from the moment the app stored the reply, not from the date in the mail, which the sender chooses. The app looks after each reading of a mailbox and at each start (`removeOld`).

Deleting cannot be undone, and the clock of a computer can be wrong by years. So one look alone deletes nothing. From 8 days before the end, a look notes that the time is nearly over. Only a look at least 3 days later, and after the end, deletes the content. A look that finds such a note too early takes it back, because the clock was wrong before. A look whose clock is before the time of storing leaves everything as it is: it cannot tell how old the reply is. Since #423 the app also looks once a day while it runs. So texts go in time when nobody looks into a mailbox, and a clock that stays wrong for 3 days or more is believed then too.

| What happens                                                                                   | When the content goes                                                                                        |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The app looks at least once a week                                                             | At the first look after the time that was chosen, 12 months for example                                      |
| It does not look for a long time                                                               | 3 days or more after the first look                                                                          |
| Somebody has chosen a shorter time, and the text is older than that                            | At the first look that comes 3 days or more after the yes, by the clock of the app                           |
| One look comes while the clock is far ahead                                                    | Not because of that. In the last 8 days, when the note is there already, it can go at once                   |
| Each start has a clock from before the reply was stored, until the time comes from the network | At the first look after the time, if the app also looks with the right clock                                 |
| Each start has a clock that falls back to a day after the reply was stored                     | Not until that ends, if there are never 3 days without such a start: each of these looks takes the note back |
| Looks come for 3 days or more while the clock is far ahead                                     | Too early                                                                                                    |
| A reply is stored while the clock is ahead                                                     | Later, by as much as the clock was ahead                                                                     |
| A reply is stored while the clock is at a time before 2026, as after a start without a battery | The whole time after the first look with the right clock                                                     |
| A reply is stored while the clock is behind, but not that far                                  | Earlier, by as much as the clock was behind, but at least 3 days after the clock is right again              |

The last two differ because nobody wrote a letter with upstream before 2026, so an earlier time is certainly wrong. Any other time could be right. To take a time back whenever it is before one that the database knows would be wrong the other way round: a clock that was ahead once would then keep every text for years.

**Damaged rows.** As in decision 0011, one damaged row hides no other. The list names it, and the reply itself is refused. The error has the table and the column, and never the value. Its content can still be deleted. If nobody can tell whether the person wants content to be kept, no reply with content is saved until somebody sets the switch again. The next look then brings what was left out. If the time of storing is damaged, the time that was chosen begins again.

**Many different times.** A look compares each text with the time of its own person, in the database. A question that lists every time there is would have a limit: SQLite refuses one with more than about 1,000 parts, and then no old text of anybody would go.

**Where a deleted text can still be.** "Deleted" means that the app cannot show it any more. Whoever gets hold of the disk can still find it in these places (#409, #384):

| Where                                                                            | For how long                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The SQLite file and its log (`-wal`)                                             | Not at all as a rule: the app takes the text out of both as soon as the deletion is saved (#422). If another program uses the database at that moment, or the disk fails, it can stay until SQLite has moved the change from the log into the file, and begun the log again. That is after about 4 MB of changes, with the next deletion of texts, or when the app stops in the ordinary way. An app with little to do can take days or weeks. The app's log says when this happens |
| The SQLite file, if the text was deleted by a version that did not overwrite yet | Until the place is used again, or somebody rebuilds the file (`VACUUM`). The app does not do that by itself                                                                                                                                                                                                                                                                                                                                                                         |
| The copies that the app makes before an upgrade                                  | Until the app removes them (#384, point 3)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Postgres                                                                         | It has no setting for this. The text stays in its files until it has cleaned up (`VACUUM`) and written something else to the place, and in its own log, copies and archives                                                                                                                                                                                                                                                                                                         |
| The disk itself, and backups of the machine                                      | Nobody can say. File systems and SSDs keep old blocks, and no app can reach them. An encrypted disk helps                                                                                                                                                                                                                                                                                                                                                                           |

SQLite only marks deleted data as free, so `openSqlite` changes three of its settings at each start, before an upgrade:

- `secure_delete = ON` overwrites the place with zeros. `FAST` is not enough: it leaves the pages that long texts have for themselves. In a trial with texts of up to 12,000 characters, 201 of 300 deleted ones were still there with it.
- `temp_store = MEMORY`. To be able to undo a change, SQLite sets the old pages aside, in a temporary file outside the data folder. When it overwrites texts, those are the very texts that are deleted.
- `journal_size_limit = 0` cuts off the old end of the log when SQLite begins it again. After a long change, such as an upgrade, that end would stay until the app stops.

If SQLite does not take one of them, the app does not start.

Right after `stopKeeping` or `removeOld` has saved a deletion, `takeOutDeleted` in `sqlite.ts` asks SQLite to move the changes into the file and to empty the log (`wal_checkpoint(TRUNCATE)`). It does not wait for other programs, because the whole app would stand still for up to 5 seconds. The deletion counts whatever comes of this step: a failure is only an entry in the app's log. Deleting a person has to call it as well (#25). Other changes do not, such as a letter that goes because its request is gone: nobody was told that it is deleted, and it leaves the files as in the second half of that row.

Tests look for deleted texts in the bytes of all these files. That is no proof for every order of changes: only a rebuilt file has nothing left for certain.

It was measured with five people who have 1,000 requests and 3,000 replies of 5 KB each (106 MB), on a machine with 4 cores that was busy with other work. The time is the median, in milliseconds.

| What                                      | Before   | With the three settings                |
| ----------------------------------------- | -------- | -------------------------------------- |
| Save the requests after a job, or a reply | 3 to 39  | The same, as far as it can be measured |
| Switch the storing off, for 3,000 replies | 43 to 44 | 81 to 105                              |
| Delete a person                           | 58 to 67 | 119 to 125                             |

An upgrade that builds the table of the replies again, with 141 MB in it, took 1.9 seconds instead of 1.1. For that moment it needed 140 MB more memory, and a log of 282 MB instead of 141. Both grow with the table (#384, point 27).

**Consequences.**

- A reply does not point to `request_view`, whose rows come and go. Both go with the person.
- An older backup brings back what was deleted since: the text, the switch and the time that was chosen, as they were. So the questions before a deletion say that a backup still has the texts, and no page says that they are gone for good. The guide to restoring has to say so as well (#26).
- Looking for what is too old reads every row, because damaged times have to be found too. The times have no index for that reason: with 30,000 replies of 5 KB on SQLite it took 15 milliseconds.
- A text that could not be fetched stays missing. To fetch it later, the mark would have to lead to the reply. A column can be added for that.

**Alternatives considered.**

- **Deleting the whole row.** It is simpler, and the reasons against it are above.
- **Keeping the ids of the mails in the replies themselves.** Then the mails that are no reply would be fetched again with each look.
- **A status "waits to be read".** It would be wrong as soon as the list of understood classes changes.
- **Deleting at once when the time is over.** A computer that starts with the wrong year would delete every text.
- **Rebuilding the SQLite file after each deletion.** Nothing would be left in it for certain. But for a file of 141 MB it takes about a second in which the app does nothing else, and as much room again on the disk.
