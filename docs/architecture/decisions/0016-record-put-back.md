# 0016. A person gets their record back when a mailbox check leaves one that cannot be used

**Status:** accepted, 31 Dec 2026 (#326). The owner decided on 29 Dec 2026 that the record from before the check is put back, and under which rules.

**Decision.** Upstream writes the record of a person's requests (`state.json`), and the app never does. This is the one exception. Right before each mailbox check the app copies the record. If the check leaves one that cannot be used, or none at all, the app puts the copy back as soon as upstream's process has ended. Then all goes on as if the check had not been. Nothing else is ever taken back: no send, and no other call of upstream.

`packages/upstream-adapter/src/gateway/record-copy.ts` does this. `read-replies.ts` makes the copy, and each piece of work that starts upstream looks first whether one is left from before (`PersonJob.run`).

**Why.** A mailbox check writes down what strangers sent, such as the id of each mail that it has looked at. So whoever can write to a person can make their record unusable. This was seen on the pinned release: one mail with an id of 400,000 characters took a record that was nearly full over the 32 MiB that the app reads, and the check ended without an error. Before this decision, no job of that person could start again. The only way out was a backup, and a backup may not know of letters that went since.

**Why an older record is safe here, and nowhere else.** The danger of an older record is that it does not know of a letter that went, so the letter goes again ([decision 0012](0012-no-job-on-another-copy.md)). A mailbox check sends nothing. And no letter can go while there is a copy, because whatever starts upstream next deals with the copy first, or does not start. So the copy never lacks a letter.

**The owner's rules, and what keeps them.**

| Rule                                                                                                                                         | What keeps it                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy has the exact bytes, is made before the check, and lies outside the person's folder, on the same disk. It is put back with a rename | It is `people/<person>.before-check`, beside the folder. A job can write only inside the folder, so nothing that runs in the check can reach it |
| It is put back only after upstream's process has ended, also when only its answer was lost                                                   | The app looks at the record after the session has settled. That is when the process is gone                                                     |
| Never across a send or any other call than the check                                                                                         | Each piece of work deals with the copy before it starts upstream. If the check was never called, the copy is only removed                       |
| While checks fail, reminders and final notices wait, and no check is repeated in a loop                                                      | `readReplies` tries once. That nothing repeats it, and that nothing is chased meanwhile, is up to the jobs (#24, #183). The port says so        |
| One log entry, and a message for the person. The check for older copies knows of it                                                          | `RECORD-01` in the log, `record-put-back` in the result. What the job left is the record that counts, so the next job starts                    |

**The steps.**

1. The app reads the record and compares it with the one that upstream left last. If somebody has replaced it, there is no check.
2. It writes the bytes to `<person>.before-check.new`, which only the app's user may read, waits until they are on the disk, and renames the file to `<person>.before-check`. A copy with that name is always whole. If the copy cannot be saved, the mailbox is not opened (`disk-full`).
3. It asks whether the job still has the person, and calls the check.
4. When upstream's process has ended, it reads the record in the folder. **If it can be used, it counts, whatever is in it.** The app waits until it is on the disk, because upstream does not, and then removes the copy.
5. If it cannot be used, the app renames the copy to `state.json`. That is one step for the file system and needs no room, so it also works on a full disk.

**On a full disk** nothing changes. A check needs free room for about three times the record: one for the copy, and two for upstream, which writes the new record before it gives up the old one. Without the copy it was two. With less, the check ends with `disk-full`, and the record is as it was. This was tried on a small disk of its own, also with one that was full from the moment at which upstream had saved half a record.

**"Cannot be used"** means that the app cannot read it as a record: it is no JSON, it lacks what has to be in it, it is over 32 MiB, it is no ordinary file, or it is gone. An error of the disk is not that. Then the app does not know what is there, so it leaves both files as they are, and no job starts for the person until it can deal with them.

**Where it can be cut off.** Nobody ever has less than before the check, wherever the app, upstream or the computer stops. The tests stop the app at each of these steps, and again while the next job makes up for it. In a trial with the pinned release, the app was killed 325 times at a random moment of a check. Each time the person had a record that can be used, and no copy was left after the next job.

| Cut off                                            | What is on the disk                     | What counts                                  | What becomes of the copy  |
| -------------------------------------------------- | --------------------------------------- | -------------------------------------------- | ------------------------- |
| While the copy is written                          | The record, and an unfinished copy      | The record                                   | The next job removes it   |
| After that, until upstream saves                   | The record, and a copy that is the same | The record                                   | The next job removes it   |
| After upstream has saved a record that can be used | The new record, and the copy            | The new record                               | The next job removes it   |
| After upstream has saved one that cannot be used   | That one, and the copy                  | The copy, for everybody who reads the record | The next job puts it back |
| Between putting it back and the end of the job     | The record from before                  | That one                                     | There is none any more    |
| While a copy that is not needed is removed         | The new record, and perhaps the copy    | The new record                               | The next job removes it   |

If the app itself was cut off in a job, decision 0012 holds as before: the person's next job starts only after an admin has said "use what is there". What the admin sees and accepts then is the record that counts.

**With the check for older copies.** The two never get in each other's way:

- After the record was put back, the gateway tells `UpstreamRuns` the fingerprint of the record from before the check. So the next job finds what the last one left.
- A record in the folder that can be used is never replaced, also when it is an older copy that somebody has put there. `RecordCheck` sees it and stops the jobs.
- If somebody puts a damaged file there while there is a copy, the copy counts. The jobs start only if it is what the last job left, as with any other record.
- When neither the record nor the copy can be used, the error is the one about the record, as without a copy.

**What the person sees.** The result has `stopped: 'record-put-back'` and no replies, because nothing that the check found is in a record that counts. The next check reads the same mail, and most likely ends the same way until somebody moves mail out of the mailbox. `RECORD-01` on the troubleshooting page says how.

**The copy holds personal details,** the same as the record: name, addresses, the companies, and what happened with each of them and when. It has no text of a reply, as the record has none ([decision 0013](0013-stored-replies.md)). It is there only during a check, or until the next job after one that was cut off. If no other job comes, it stays as long as the record itself. **Whoever deletes a person has to delete `people/<person>.before-check` and `people/<person>.before-check.new` as well,** after that person's job has ended (#25). A backup of a person's folder needs the copy too, if there is one (#26).

**What this does not do.**

- It does not put back upstream's other files, such as drafts of answers. Upstream writes these again from the record.
- It does not notice a record that can be read and is wrong. The app takes that for what upstream made of the mail. In the trial with 30,000 odd mails in [the findings](../../research/upstream-findings.md), there was none.
- It does not end the cause. As long as the mail is there, no check gets to the end, and no reply is noticed. A limit in upstream would be needed for that.
- Two processes of the app could meet at the copy, when one of them lost the job because it had no database for 2 minutes. Then a copy can be missing, and an unusable record stays, as it was before this decision. The next job of that person does not start before the first process has saved what it left (decision 0012), so it takes an admin who says "use what is there" in just that moment.

**Alternatives considered.**

- **Upstream's own copy, `state.bak`.** It is the save before the last one. Upstream writes it in the same moment as the new record, in a folder that a job can write to. After two saves it would be the unusable one itself.
- **Letting an admin decide each time.** Nobody can repair such a record, and the mail would do it again to the next one.
- **Taking a backup back.** It can lack a letter that went, and decision 0012 is there to prevent just that.
- **Copying into the person's folder.** Upstream and whatever runs in its sandbox could change the copy.
- **A hard link in place of a copy.** It costs no room. But it stays the same file, so whoever writes into the record without replacing it changes the copy too.
