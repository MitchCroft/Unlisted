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

**"Look at everything"** is `mayBeSent`, with every value read anew: the person, their agreement, whether whoever approved may still do it, the version of the details in the folder, the mailbox, the letters in doubt, and what waits in upstream, read last. The lock of the person is held for all of it, because it is one job.

**Nothing is tried again.** An approval counts for one job and one `begin`, so a job that was cut off, or whose mail server went away, is over. What did not go needs another approval. Only `end` is repeated, by `AfterJobs`, until it is saved, and saving it twice changes nothing.

**Not to know something counts as no.** If the database does not answer between two batches, the send stops.

## Which way it goes when the plan left it open

Each time, fewer letters go.

- **One letter that cannot be left out keeps all others from going** (`not-set-aside`). The same if upstream says yes and still has it.
- **Going back to fewer companies ends a send that is on its way,** although all that is left may be for companies that are still chosen (`not-chosen`).
- **A mailbox whose password is gone or cannot be read counts as changed** (`mailbox-changed`), and nothing goes.
- **A job that names another approval than its own, or a number of letters, sends nothing** (`damaged`). No version of the app makes one.
- **The limit of a day has three results.** All go. Or some first letters are held back and still wait, and the job is `done`: the person sees them, and they need another approval. Or nothing goes at all (`daily-limit`), because no first letter may go today and upstream cannot send the answers alone.

## Letters without a send

`act` never sends. It takes only letters that say exactly what the person was shown: a fingerprint of each is in the job. One that changed stays as it is, the others are done, and the job fails with `letters-changed`. Setting aside is only for the owner of the person, as approving is, because a first letter that is set aside leaves its company out from then on.

**After "it went" or "count it as sent",** upstream still has the letter waiting, and would send it with the next approval. So the answer starts an `act` job that marks it, and nothing goes before that. If a letter waits by now that says something else, that one is not marked: the person has to look at it. If upstream cannot do it each time, the owner of the person can close the question (`close-anyway`). The letter then still waits in upstream, so the next page has to say that it already went.

## What people are told

The record of the job has one of three new words ([0023](0023-why-a-job-failed.md)): `nothing-sent`, `sending-stopped` and `letters-changed`. Why exactly is in `sending.stopped`, for the page of the send. A refused password is `wrong-password`, as in [0026](0026-the-list-and-what-people-are-told.md). The log has the id of the job, the reason and numbers, and never a name, an address or a text.

## The number of letters in a day

`LETTERS_A_DAY`, from 1 to 500, and 50 if it is not set. A day begins at midnight in the time zone of `TZ`, or of the computer if there is none.

## How it is tried

- `send-approved.test.ts` ends the job at every single step, with fakes.
- `killed-while-sending.test.ts` does it with the real server part in a process of its own, which is killed or told to stop at each step that changes something, with SQLite. The same is there for Postgres in `packages/db`.
- `sending-live-upstream.test.ts` does it with the pinned upstream in its sandbox and a mail server on the same computer.

The last two then compare what the mail server got with what the database says, letter by letter. After that the person answers truthfully and approves the rest, and at the end each company has its letter exactly once.

## What it costs

- **Before each batch, everything is read again,** the record of upstream included. That is some milliseconds, and a batch takes 20 seconds.
- **If the app ends in step 2 to 4,** the letters that were left out stay so, and the audit trail has no entry for them. The approval itself, with what was to be left out, is in the database.
- **Going back to fewer companies in the middle of a send** costs another approval for the rest.

## Not chosen

- **Trying again by itself after a lost connection.** A letter could arrive twice, which the owner has ruled out.
- **Leaving out what can be left out, and sending the others.** Upstream would send the one that stayed.
- **Sending what still fits when something changed.** What goes would then not be what the person pressed "Send" for.
- **A button to stop a send.** Not in version 1 (the owner's decision). Taking back the agreement stops one.
