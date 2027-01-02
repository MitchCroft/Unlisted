# 0011. The database keeps facts about requests, and the status is worked out when somebody looks

**Status:** accepted, 30 Dec 2026 (#168).

**Decision.** `RequestReadModel` in `packages/core` copies what the app shows of a person's requests and letters from upstream's record into the database: `request_view`, `letter`, and one row for each person in `read_model`. It reads the record once and saves what differs in one transaction. The rows hold facts, such as upstream's state and the date of the reminder. The dashboard bucket, the label and the note are not stored. `statusOf` works them out from a row and the time now.

**Why no stored status.** A status goes out of date by itself. A request moves to "You can complain" when 14 days have passed since its reminder, and nothing in upstream's record changes that day. A stored status would be wrong until the next job, up to a week later. It would also be wrong after every change of the wording or of the mapping.

**How the dashboard gets lists and filters.** `RequestRepository.list` reads one person's rows, by the start of the primary key, and only the columns that a list shows: no letters, no form texts and no history. That is about 1,000 small rows. The server calls `statusOf` for each, and then filters, sorts, searches and counts in memory. It never reads the rows of somebody whom it does not show. A page with several people asks once for each. Letters and history are read for one request, when somebody opens it (`find`), and all waiting letters for the review (`listWaiting`).

**When the record is not the newest one.** The rows then stay as they are, the log says why, once, and the caller gets the reason. The page goes on showing when the record was read last.

| Reason        | When                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `cannot-read` | The folder or the record cannot be read: missing, damaged, in use. When the database does not answer, `rebuild` throws that instead (#175) |
| `lost`        | There is no record, and there was one before                                                                                               |
| `older`       | A request that a letter went for is not in the record, went at another time, or has lost a line of its history                             |
| `other`       | Only for a look between two jobs: it is another record than the last job left ([0026](0026-the-list-and-what-people-are-told.md))          |
| `gone`        | There is no such person any more, for example because they were deleted during a job                                                       |
| `busy`        | Other rebuilds of the same person were faster five times                                                                                   |

- `older` works without a stored copy of the record, because upstream never does any of this itself. A test on the pinned release checks that ([upstream findings](../../research/upstream-findings.md), section 3). It has to be looked at again with each new release.
- It cannot see an older copy that differs only in letters that never went, in what waits, in who is left out or in the person's details. No job starts on such a copy all the same: [decision 0012](0012-no-job-on-another-copy.md) compares the whole record.
- Nobody has to have done anything wrong for `older`. These are the ways to get there:
  - An older copy of the folder was put back, by mistake or on purpose.
  - The person's record was damaged, and `state.bak` was put in its place, as upstream itself advises. It is one save older.
  - The power failed right after a job. Upstream does not wait until its record is on the disk (read), and the database does. So the folder can come back one save older than the rows. This was not reproduced.
  - The database is damaged in a way that the next rebuild cannot mend, for example a row that belongs to another person now. Other damage is repaired, see below.
- Whatever the cause, an admin can say "use what is there" (`useWhatIsThere`, decision 0012). `rebuild` takes that as `acceptOlder`.

**Two rebuilds at once.** `read_model.version` changes with each save. A rebuild first notes the version, then reads the record, and its save is refused if the version is another one by then. It starts again from the beginning. So a rebuild that was slow cannot put older rows in place of newer ones, and each change is in the result of exactly one rebuild. On Postgres the saves for one person take turns on the row of the person. A change of the person's own details waits for them too. The person cannot be deleted in the middle, either.

**Letters.** One table holds both kinds. The ones that wait are replaced as a whole when any of them differs. The ones that went are only added and never changed. Upstream forgets the text of some of them, so these rows are then the only copy. This makes them more than a read model: a backup of the database has to include them.

- A letter that upstream still has is kept once: the text tells whether it is there, and the subject if upstream still knows it.
- Upstream records neither the address that a letter went to nor when the second letter of a request went, and no answers and reminders that went. `addSent` keeps those when the app sends them (#178). It has to come before the rebuild: in the other order the first letters are there twice. For letters from before that, the address is empty.
- A letter that went and is damaged stays where it is. The page can say that there was one. If upstream still has the text, it is kept again.

**A letter that was only taken for sent** (`request_view.not_sent`, #266). When a company writes again while its letter waits to go to a new address, upstream writes "Sent." and the reply, and nothing went. The record looks the same as when a person had marked the letter as sent and the reply came later, so the record alone does not tell. The app decides it in the rebuild, in the same step that saves the other rows:

- The adapter says which line can be such a one (`perhapsNotSent`): the newest "Sent." after another one that went, with a reply right behind it.
- It counts only when the line is new since the last read, and one look for replies is all that lies between. The mark of decision 0012 says which job it was. After a crash, all jobs since the last read have to be of kinds that send and mark nothing. The day of the line has to fit the job, so that an older database that was put back says nothing wrong.
- It is not said of a letter that somebody was asked about, because then it may have gone.
- It stays for as long as that line is the last one of the letter, and the letter does not wait again.
- In all other cases nothing is said. The same counts for letters from before this was built, and when the row is damaged and written again. Then the letter is missing from the list of those that went, and nobody is told why.

**Which details a text was written with** (`request_view.details`, #254). Upstream keeps a text as it was written once something went for its request, and does not note which details it has. The app works that out from two reads of the record, and never from the words of a text: a name can be a part of another word.

- The adapter makes a print (the first 16 characters of a SHA-256) of each text and of four parts of the person's details in the record: the name, the email addresses, the town, region and country, and the place whose law counts. For a final notice, the law of the request counts too.
- For the place it also keeps which first letter upstream writes there. That is the same one for two places whose letters are the same word for word, as `letterSha256` in the generated data about places says (`firstLetterOf`). Another place makes a first letter old only when both this and the place differ. So nothing is called old because somebody in Sweden takes "Sweden" in place of "EU", or because a newer upstream has other words for the same place. Where the words change from a day on, or upstream writes no ordinary letter, nobody can tell, and the page says "perhaps" unless something else changed as well.
- It knows from the kind of a text which of these parts it has. An answer or a reminder has only the name, so another address does not make it old. A test holds this against the pinned release. Of a kind that it does not know, and of companies with texts of their own, nobody can tell.
- A text with the same print as in the last read keeps what it was written with. A text that is new since then has the details of now only if the details were the same at the last read. If both are new, nobody can tell which came first. As long as nothing went for a request, its letter and its form always have the details of now, because upstream writes them again.
- The subject of the first letter has a print and a name of its own (#582), because each follow-up continues it. The text of that letter would not do: upstream can put the text for a form in its place and keep the subject. Whether a subject has a name follows from how it begins, with the name of the law and "from", and never from a look for the name. A subject with another name is another subject, so what is known of one stays true for as long as it is there. Where it is not known, the app says nothing, and not "perhaps".
- Nobody can tell either for texts from before this was built, for the first read of a person, after a record that was put back, and when the row was damaged. The app says so, and the next text is known again.
- All of this compares with the details that upstream has. While these are not those of now (`FolderDetails.versionIn`), or nobody knows which ones it has, each text that waits only may have old details, also one of which nothing went.
- What upstream set aside after a move is the line for it that came in the one job that changed the details, and only when the place is another one since. Any other job can have set it aside for a person.

The prints stand beside the letters themselves, so they tell nothing more to whoever can read the database. They are in no log and no answer of the server.

**Damaged rows.** As for people ([decision 0010](0010-people-and-consent.md)), one damaged row hides no other. The next rebuild writes damaged requests and waiting letters again, with a warning in the log that names the table and the column. A list of waiting letters that lacks one is refused, because nobody could approve what is not shown.

A damaged value can also look right: another reference, another time, another letter in a line of the history. Compared with the record, that would look the same as an older copy, and the list would stand still although the folder is fine. So each row has a checksum of these three values. If it does not fit, the row is damaged and is written again like the others.

Damaged rows still count when the record is checked. If a request that went has a damaged row and is not in the record, the record is older, and if there is no record at all, it is lost. If the checksum still fits, so that the damage is in another column, the row is compared like a whole one, with its time and its history. If it does not fit, only the reference is compared, and an older copy is not noticed if that row alone would show it. There is one exception: when the reference itself is damaged, the record has a request that went and that the app does not know, and it takes the place of the row.

Only a rebuild looks at the checksum. A page shows such a value until the next one.

**Characters.** Postgres stores neither the character with the number 0 nor half of a pair of characters. Mails can put both into the record. They become the usual sign for an unreadable character, on both databases.

**What it costs.** Measured with five people who have 1,000 requests each, 300 letters that wait and 700 that went, of 2.6 KB each, on a machine with 4 cores that was busy with other work. The time is the median, in milliseconds, for one person.

| What changed since the last rebuild | SQLite: whole rebuild | database held | Postgres 16: whole rebuild | database held |
| ----------------------------------- | --------------------- | ------------- | -------------------------- | ------------- |
| Nothing                             | 47                    | 2             | 61                         | 7             |
| 20 requests                         | 48                    | 3             | 59                         | 10            |
| 20 requests and the waiting letters | 67                    | 21            | 84                         | 37            |
| All requests that went              | 98                    | 53            | 188                        | 128           |
| Everything, the first time          | 109                   | 95            | 222                        | 207           |

A list takes 6 ms on SQLite and 7 ms on Postgres, one request with its letters 1 and 2 ms. While SQLite is held, nobody else can write. On Postgres only saves for the same person and changes of that person's details wait. The checksums came after this was measured. They take 2 or 3 ms for 1,000 requests, nearly all of it before the database is held. The database of the five people had 24 MB.

**Consequences.**

- `request_view.next_action` stays empty. A migration that has run cannot be taken back, and what comes next is part of the status.
- `letter` and `read_model` point to `person` and not to `request_view`, whose rows come and go. All three go with the person.
- A field that a later release of upstream adds changes nothing here until somebody adds a column for it.

**Alternatives considered.**

- **Storing the status too, and rebuilding once a day.** It is still wrong for up to a day, and the filter on a stored status saves nothing at this size.
- **Replacing all rows of the person each time.** It is simpler. Even without the letters that went, it held SQLite for about 60 ms after every job instead of 2 or 3, and Postgres for about 160 ms instead of 10.
- **One table for waiting letters and one for those that went.** They have the same columns, and the review and the sent log show the same things.
- **Telling damage from an older copy without a checksum,** by how the two differ. An older copy that upstream has worked on since has other lines in the same places, just as a damaged row has. It is the most dangerous kind, because letters can go twice.
- **Refusing a record by its fingerprint alone.** Every change gives another fingerprint, so after a job it cannot tell a newer record from an older one. Before a job nothing may have changed, so there the fingerprint is what counts (decision 0012).
