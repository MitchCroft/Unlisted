# 0028. The job that sends looks at everything three times, and never tries again

**Status:** accepted, 31 Dec 2026 (#178, part two). The plan is the owner's. What an approval is and when it counts is in [0024](0024-approvals-and-open-questions.md). This says how the job uses it.

**Decision.** `SendApproved` in `packages/core/src/sending` does one job of the kind `send_approved`, for one approval. `ActOnLetters` does the jobs of the kind `act`: set letters aside, or mark them as sent. Nothing else in the app can make upstream send, set aside or mark. Both work only with what they are given: the mailbox, the folder and the database come in as ports, so that practice mode (#371) can give them others.

## The steps of a send

| Step                                                        | What it is for                                                                                          | If the app ends right after it                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1. Find the approval of this job, and look at everything    | Nothing is touched for an approval that does not fit any more                                           | Nothing went. The person approves again                                |
| 2. Have upstream leave out what the person left out         | Upstream sends all that waits, so this has to be gone from there before                                 | Nothing went. Some letters are left out already, as the person wanted  |
| 3. Read what upstream has now                               | Its answer does not count, only its record. If one of them still waits, nothing goes                    | As above                                                               |
| 4. Look at everything again, and count the letters of today | It is as late as it can be: only the next step comes between this and the first letter                  | As above                                                               |
| 5. `begin`: every letter that is to go is marked as open    | From here on, a letter can have gone                                                                    | The person is asked about each of them                                 |
| 6. `sendQueued`, which asks before each call of upstream    | The look of step 4 once more each time. Some have gone by then, so it is enough that nothing else waits | The person is asked about each one that upstream has not noted as sent |
| 7. `end`: what became of each letter                        | With it, the letters that went are kept with address, time and text                                     | Nothing is open                                                        |

**"Look at everything"** is `mayBeSent`, with every value read anew: the person, their agreement, whether whoever approved may still do it and has an account that works, the version of the details in the folder, the mailbox, the letters in doubt, and what waits in upstream, read last. The lock of the person is held for all of it, because it is one job.

**Nothing is tried again.** An approval counts for one job and one `begin`, so a job that was cut off, or whose mail server went away, is over. What did not go needs another approval. Only `end` is repeated, by `AfterJobs`, until it is saved, and saving it twice changes nothing.

**Not to know something counts as no.** If the database does not answer between two batches, the send stops.

**Between two batches the job is asked twice whether it still has its person:** before the look, and after it, because a look can take long.

**No batch begins later than 20 minutes after the start of the job** (`time-limit`). A job is stopped after 30 minutes, and a letter that is on its way then would be in doubt for that reason alone. What had not gone waits for another approval, so 500 letters in a day can take more than one. One call of upstream can still take longer than that when hundreds of answers and reminders go with it, because upstream takes them all at once.

## Which way it goes when the plan left it open

Each time, fewer letters go.

- **One letter that cannot be left out keeps all others from going** (`not-set-aside`). The same if upstream says yes and still has it. A first letter that goes again to a new address is always such a one, so an approval that sets it aside is refused before there is a job (#266).
- **Going back to fewer companies ends a send that is on its way,** although all that is left may be for companies that are still chosen (`not-chosen`).
- **A mailbox sends only while it is connected** ([0027](0027-connecting-a-mailbox.md)): what is saved now passed its test, and its password can be read and was not refused. For the job every other one counts as changed (`mailbox-changed`). It is decided from the same read that opens the password. An approval asks the same and says `mailbox-not-ready`. If the mail server refuses the password in a send, that is kept, and nothing uses the mailbox before somebody has typed one in and it has passed a test.
- **What somebody approved whose account an admin disabled does not go.** The access check refuses a disabled account everything, so the job does not even start (`not-allowed`). One that still waits when the account is disabled ends so in the same step, and cannot run once the account is enabled again (#584). A send that is on its way ends at the next look, before the next batch. What had not gone still waits as it was. It goes only when the account is enabled again **and** somebody approves it again: nothing goes by itself. Since #78 this is asked in the access check alone, for every job.
- **A job that names another approval than its own, or a number of letters, sends nothing** (`damaged`). No version of the app makes one.
- **The limit of a day has three results.** All go. Or some first letters are held back and still wait, and the job is `done`: the person sees them, and they need another approval. Or nothing goes at all (`daily-limit`), because no first letter may go today and upstream cannot send the answers alone.

## Letters without a send

`act` never sends. It takes only letters that say exactly what the person was shown: a fingerprint of each is in the job. One that changed stays as it is, the others are done, and the job fails with `letters-changed`. Setting aside is only for the owner of the person, as approving is, because a first letter that is set aside leaves its company out from then on.

**After "it went" or "count it as sent",** upstream still has the letter waiting, and would send it with the next approval. So the answer starts an `act` job that marks it, and nothing goes before that. If a letter waits by now that says something else, that one is not marked: the person has to look at it. If upstream cannot do it each time, the owner of the person can close the question (`close-anyway`). That is refused while an `act` job of the person waits or runs (`still-telling`), because it may still work.

**A letter whose question was closed that way does not go again by a mistake.** It still waits in upstream, so it is on the next page. `SendingRepository.approve` refuses it (`may-arrive-twice`, with the names) unless the person says of that very letter that it may arrive twice. That counts for one approval. A first letter is the same one also when it says something else by now. A follow-up is the same one only with the same words to the same address, because a company can ask several times. To set it aside needs no such word. A letter that went as it should can be approved again with the same text: a company may ask the same thing twice.

**"I sent this myself" and "set aside" count from the moment that somebody presses.** Until the `act` job is over, upstream still has the letter waiting. So:

- While such a job of the person waits or runs, no approval is saved (`still-telling`). That is decided in the step that would save it. The other way round it is the same: the job is saved only if no send of the person is on its way and no letter is in doubt.
- If the job fails, is cut off or runs out of time, what was said is not lost. The jobs of a person are kept until the person is deleted, so the ones that failed say which letters it was about (`undoneDecisions`). It is over for a letter when a later job has marked it or set it aside.
- A letter that somebody said they sent then goes only with the same word as above (`may-arrive-twice`). That is by its name, also when it says something else by now.
- One that could not be set aside goes with the next approval, but not in silence: the page says that it still waits because that did not work. A reminder does not: the app remembers that it was set aside, so the job that sends takes it out first, and no page shows it (#289).
- A page that was opened before that shows neither, so it cannot approve these letters (`look-again`). For that, the version of the list that a page gets has the failed jobs in it (`listVersionShown`), while a letter that they name still waits.

## What people are told

The record of the job has one of three new words ([0023](0023-why-a-job-failed.md)): `nothing-sent`, `sending-stopped` and `letters-changed`. Why exactly is in `sending.stopped`, for the page of the send. A refused password is `wrong-password`, as in [0026](0026-the-list-and-what-people-are-told.md). The log has the id of the job, the reason and numbers, and never a name, an address or a text.

## The number of letters in a day

`LETTERS_A_DAY`, from 1 to 500, and 50 if it is not set. A day begins at midnight in the time zone of `TZ`, or of the computer if there is none.

## How it is tried

- `send-approved.test.ts` ends the job at every single step, with fakes.
- `killed-while-sending.test.ts` does it with the real server part in a process of its own, which is killed or told to stop at each step that changes something, with SQLite. The same is there for Postgres in `packages/db`.
- `sending-live-upstream.test.ts` does it with the pinned upstream in its sandbox and a mail server on the same computer.

- `letters-live-upstream.test.ts` does it over HTTP, with the same upstream, and kills the job that marks a letter or sets it aside.

The two before the last then compare what the mail server got with what the database says, letter by letter. After that the person answers truthfully and approves the rest, and at the end each company has its letter exactly once.

## What it costs

- **Before each batch, everything is read again,** the record of upstream included. That is some milliseconds, and a batch takes 20 seconds.
- **If the app ends in step 2 to 4,** the letters that were left out stay so, and the audit trail has no entry for them. The approval itself, with what was to be left out, is in the database.
- **Going back to fewer companies in the middle of a send** costs another approval for the rest.

- **A failed "I sent this myself" stays until a later one works.** Whoever sends the letter anyway is asked once more each time that it waits again.

## Not chosen

- **A column that says of a letter what somebody decided about it.** It would need a migration, and the jobs have it already.

- **Trying again by itself after a lost connection.** A letter could arrive twice, which the owner has ruled out.
- **Leaving out what can be left out, and sending the others.** Upstream would send the one that stayed.
- **Sending what still fits when something changed.** What goes would then not be what the person pressed "Send" for.
- **A button to stop a send.** Not in version 1 (the owner's decision). Taking back the agreement stops one.
