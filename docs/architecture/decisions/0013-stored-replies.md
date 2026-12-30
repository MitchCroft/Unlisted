# 0013. The fact that a company answered stays, and what it wrote can go

**Status:** accepted, 30 Dec 2026 (#172).

**Decision.** `reply` has one row for each answer of a company, with two parts:

- **The fact:** to which request, when the mail came, what upstream took it to mean, and when somebody first said that it is read. It stays for as long as the person does.
- **The content:** the sender, the subject and the text, whether the text is cut, and whether there was an attachment. It goes when the person switches the storing off (after a question, by the owner's decision on #172), and after 12 months. It is also missing when the mail could not be fetched. The row says which of the three it was. While the switch is off, that is always the reason, also when nobody tried to fetch the mail.

**Why the fact stays.** The timeline of a company would have gaps without it, and an answer that upstream did not understand would no longer be shown as waiting although nobody had read it. Upstream's record keeps the same line in its history, so to remove it here would hide it and not delete it.

**What else stays.** "Deleted" is about the content in `reply`. These are kept as well, until the person is deleted:

- a mark for each mail that was looked at (`seen_mail`, see below);
- the app's copy of the request, in `request_view`: its state, such as "refused", the day and the meaning of each answer in `log` and `last_event`, and the reference number that the company gave, in `their_ref` and in `log`. The app copies them from upstream's record after each job;
- the letters to the company, also those that answer what it wrote;
- upstream's own record in the person's folder, which only upstream writes. It has the same about the request, the whole id of each mail that upstream has read, and a new address or the link of a form if the company named one. It goes with the folder.

So the day and the meaning would still be there if the row went. Only the row has the exact time and whether somebody has read the answer.

**Each mail once.** `seen_mail` has a mark for each mail that the app has looked at, also for those that are no reply. Upstream never forgets a mail that it has read, so the marks stay as well when the content is deleted. Otherwise the next look would take the same mail for a new one and store its text again. The marks belong to a person, because two people can use one mailbox. A mark is a hash of the mail's id: an id can have 100,000 characters, which no index takes, and the sender chooses it.

A look asks which mails have no mark (`notLookedAt`), fetches those, and saves replies and marks in one step (`add`). If it is cut off before that, the next look does the same work again. If two looks bring the same mail at once, the second one stores nothing. Each reply is in the answer of exactly one `add`, so nobody is told twice. A look that is cut off right after `add` has told nobody yet: #183 has to make up for that.

**Two mails with the same id.** The sender chooses the id, so two different mails can have the same one. If one look brings both, both replies are stored. They count as the same mail only if the request, the class, the sender, the subject, the text and the attachment are the same. The date is not compared, because a mail that is in two folders can have two. If only one of the two copies could be fetched, the look has to bring that one alone: a reply without its text does not say the same. If the second one comes later, `notLookedAt` says that its id is known, so nobody fetches it, and the app does not notice. Whoever reads the mailbox can see it (#169, #183).

**The switch.** `person.keeps_replies` is read in the same step in which a reply is saved, and on Postgres a save and a change of the switch take turns. So no text can be left behind by a look that began before the switch went off. The question names how many replies lose their text, and the answer counts only for that many. If one more has come since, the app asks again.

**When a reply waits to be read.** Nothing stores that. `waitsToBeRead` works it out from the class and from `read_at`: the classes `unclear` and `click_link` wait, and so does any class that a later upstream release brings. That somebody has read a reply counts for everybody who sees the person, because it says that the matter is dealt with.

**What is taken from a mail.** A mail is written by strangers, so `ReplyKeeper` makes it fit first:

- At most 100,000 characters of text, which is what upstream reads, and 1,000 of the sender and the subject.
- Characters that Postgres does not store become the usual sign for an unreadable one, as in [decision 0011](0011-stored-requests.md).
- A date that cannot be right becomes the time of the look: none, one in the future, or one more than a day before the letter went. The order of the timeline would be wrong otherwise.

**When 12 months are over.** They count from the moment the app stored the reply, not from the date in the mail, which the sender chooses. The app looks after each reading of a mailbox and at each start (`removeOld`).

Deleting cannot be undone, and the clock of a computer can be wrong by years. So one look alone deletes nothing. From 8 days before the end, a look notes that the time is nearly over. Only a look at least 3 days later, and after the end, deletes the content. A look that finds such a note too early takes it back, because the clock was wrong before. A look whose clock is before the time of storing leaves everything as it is: it cannot tell how old the reply is.

| What happens                                                                                   | When the content goes                                                                                        |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The app looks at least once a week                                                             | At the first look after 12 months                                                                            |
| It does not look for a long time, or the operator has chosen a shorter time                    | 3 days or more after the first look                                                                          |
| One look comes while the clock is far ahead                                                    | Not because of that. In the last 8 days, when the note is there already, it can go at once                   |
| Each start has a clock from before the reply was stored, until the time comes from the network | At the first look after 12 months, if the app also looks with the right clock                                |
| Each start has a clock that falls back to a day after the reply was stored                     | Not until that ends, if there are never 3 days without such a start: each of these looks takes the note back |
| Looks come for 3 days or more while the clock is far ahead                                     | Too early                                                                                                    |
| A reply is stored while the clock is ahead                                                     | Later, by as much as the clock was ahead                                                                     |
| A reply is stored while the clock is at a time before 2026, as after a start without a battery | 12 months after the first look with the right clock                                                          |
| A reply is stored while the clock is behind, but not that far                                  | Earlier, by as much as the clock was behind, but at least 3 days after the clock is right again              |

The last two differ because nobody wrote a letter with upstream before 2026, so an earlier time is certainly wrong. Any other time could be right. To take a time back whenever it is before one that the database knows would be wrong the other way round: a clock that was ahead once would then keep every text for years.

**Damaged rows.** As in decision 0011, one damaged row hides no other. The list names it, and the reply itself is refused. The error has the table and the column, and never the value. Its content can still be deleted. If nobody can tell whether the person wants content to be kept, no reply is saved until somebody sets the switch again. The next look then brings what was left out. If the time of storing is damaged, the 12 months begin again.

**Consequences.**

- A reply does not point to `request_view`, whose rows come and go. Both go with the person.
- "Deleted" means that the app cannot show it any more. The database overwrites the place on the disk only later, and older copies and backups still have the text (#384).
- An older backup brings back what was deleted since: the text, and the switch as it was. The guide to restoring has to say so (#26).
- Looking for what is too old reads every row, because damaged times have to be found too. The times have no index for that reason: with 30,000 replies of 5 KB on SQLite it took 15 milliseconds.
- A text that could not be fetched stays missing. To fetch it later, the mark would have to lead to the reply. A column can be added for that.

**Alternatives considered.**

- **Deleting the whole row.** It is simpler, and the reasons against it are above.
- **Keeping the ids of the mails in the replies themselves.** Then the mails that are no reply would be fetched again with each look.
- **A status "waits to be read".** It would be wrong as soon as the list of understood classes changes.
- **Deleting at once when the time is over.** A computer that starts with the wrong year would delete every text.
