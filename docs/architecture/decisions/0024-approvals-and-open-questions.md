# 0024. An approval counts once, for exactly what was shown, and a letter in doubt stops the others

**Status:** accepted, 31 Dec 2026 (#178, part one). The plan is the owner's. This says how it is stored and checked. Part one sends nothing: the job that sends is part two ([0028](0028-the-job-that-sends.md)).

**Decision.** Pressing "Send" stores one row in `sending` and one row in `sending_letter` for each letter that was on the page. Both stay for good, until the person is deleted. All rules are pure functions in `packages/core/src/sending`, and both databases decide with them, inside one transaction.

## What an approval says

- **Every letter that waited,** each with a fingerprint of all that was shown of it: company, address, subject, text, and whether approving sends it. The page gets the fingerprints with the letters and sends them back, so they say what was on the screen and not what is stored by then. Each letter has a part: it goes, it is set aside, or it is for sending by hand. A page that leaves out a letter without a word is out of date.
- **The version of the list, the version of the details, and the agreement.** An agreement that was given again is another one, also with the same words, because its time is another. The page sends back which one it showed. If another one counts when the person presses, nothing is approved.
- **The mailbox** that the letters go from: which one, the account and the server. Not the password, so typing it in again needs no new approval. The page sends this back too, and it is compared with the mailbox that is connected when the person presses.
- Whether the person sends although the mail server refuses. That counts for this one time.
- Who approved, and when. Only the owner of the person can (until #356).

A fingerprint of all of that is stored too and is what the job names. If something in the rows is damaged, nothing goes.

**It counts once.** A person has one unfinished send at most, which a unique index keeps, also when two processes ask at the same moment. The second press gets the answer "on their way" and the id of the first send. The approval, its job and the entry of the audit trail are saved in one step.

**The version of the list** (`read_model.letters_version`) is random. It changes when the letters that wait are replaced by others, when an admin says "use what is there", and whenever something comes of a send. A look for replies that finds nothing new does not change it, so nobody loses the page they are reading. No version is used twice, so an approval of an older list cannot fit by chance. The page gets it with an addition while a letter waits that could not be set aside or marked ([0028](0028-the-job-that-sends.md#letters-without-a-send)).

## May it be sent now?

`mayBeSent` compares the approval with everything as it is now, and gives one of twelve reasons when the answer is no. The job asks before it does anything, again when upstream has left out what was set aside, and before each batch. Before the first letter, what waits has to be exactly what was shown. Between batches some have gone, so there it is enough that nothing new waits.

**A send cannot begin without that yes.** `begin` takes it instead of the letters, and nothing but `mayBeSent` can make one: leaving it out does not compile. What is saved as open is what was looked at, and `begin` compares it once more with the stored approval, letter by letter. A yes from while a letter that was set aside still waited does not count.

It does not look at the companies that are chosen. The adapter does that before it sends (#398).

## The open question

**Before the first letter goes, every letter that is to go is marked as open**, with its whole text. That is saved for good before upstream starts. If the app is killed at any moment after that, the question is there when it is back. The result of the send answers it for each letter that upstream has told of.

**If a letter is still open, the person is asked:** "It went", "It did not go" or "I cannot tell". After "I cannot tell" they choose: send it again, or count it as sent. That choice is not offered first, so that nobody takes it without having looked.

**About several letters there is one question** (the owner's decision of 2 January 2027, #551): "Which of these are in the folder “Sent” of your mailbox?" Nothing is ticked before. One press notes those that are ticked as gone and the others as not gone. If none is ticked, the page asks once more. A letter that somebody says they are not sure about gets "I cannot tell", and then the choice below.

- **All of it counts, or nothing** (`answerList`, `changesByList`). Each letter that the answer names has to be one that nobody has said anything about. Otherwise another window, another person or an earlier press was faster, nothing is saved, and the page says so and shows the newest state. A letter that the answer does not name stays open: the page leaves out those that upstream has recorded as sent while the folder is on hold.
- **The page says how many of them can have gone at most** (`mostThatWent`): each answer and reminder, and as many first letters as the day had room for, less those that upstream has recorded. It is never too small as far as the app knows. What somebody only said, and what the mail server refused, takes nothing away from it. Where the stored numbers do not fit together, the page says that it cannot tell, and names no number.
- **Somebody who ticks more than that is asked once more, and then believed.** What they see in their mailbox counts for more than a number of the app, which can be wrong after a restore.
- They stand in the order in which upstream sends. So those that went are the first ones, apart from first letters for which the day had no room.

**About several letters of which somebody cannot tell there is one question too** (the owner's decision of 2 January 2027, #585): "Which of these should go again?" Those that are ticked wait for the next send, which needs a yes as always, and may arrive twice. The others count as sent, and their companies may never have got them. Either can be wrong, so nothing is ticked before.

- **Before anything is noted, one question says what follows from it,** with both numbers, also when none or all are ticked. It is about the letters that were there when it was asked, and exactly those are sent. If one of them has an answer by then, nothing is noted.
- **The same rules as for the first list:** all of it counts or nothing, and only for letters of which somebody has said that they cannot tell. The page says how many of these can have gone at most, and says nothing of it when that cannot be known.
- **"Counted as sent" and "went" stay apart** in what is stored, in the audit trail and in the result of the send. "Sent letters" and the page of the company say of such a letter: "Counted as sent. Nobody knows whether it went." (#589). The time limit and the reminder stay as for one that went.
- **A complaint because nobody answered is not offered** while every letter to that company only counts as sent. It is offered again once a reminder went for certain, or when the company has answered. Upstream reminds once: if the reminder only counts as sent too, no other goes. Then the app offers a complaint only after an answer of the company. What somebody does by themselves stays possible.
- **Which letter it is comes from what is stored,** from the answer and the kept letter, never from a guess. Where that does not settle it, the letter is shown as counted: after "Close the question", which does not keep what was said before, and where two letters are the same word for word and have different answers.
- With one letter it stays a question with two buttons.
- Whoever gives no answer can leave. Nothing goes for this person until there is one.

**While the folder cannot be read, nobody is asked and no answer counts** (`GoneByFolder`). After a cut-off, the record says which letters went for certain, but they are stored as gone only after an admin has looked at the folder. If the record cannot be read in that time, any of them may have gone. So the page does not call them unknown: it says that the folder cannot be read, and looks again by itself. An answer about one of them is refused (`folder-unreadable`), and so is one about a letter that the record says went (`letters-changed`). The same holds while a job of this person waits, because then nobody can tell whether the folder is on hold.

| What is known                              | Writing letters, looking for replies                                       | Sending, changing the details, everything else |
| ------------------------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------- |
| Nobody has said anything                   | stops                                                                      | stops                                          |
| "I cannot tell"                            | goes on, and upstream is asked to write no other letter for these requests | stops                                          |
| It went, and upstream still has it waiting | goes on, in the same way                                                   | stops, except the job that tells upstream      |
| It did not go, or send it again            | goes on                                                                    | goes on                                        |

**This is in one place that every job passes:** `OpenQuestions.guard`, around all handlers and inside the check for another copy of the folder. A new kind of job is stopped by everything in doubt until somebody decides otherwise.

**Upstream's record is looked at first.** If it says that exactly this text went, or that this address was refused, nobody has to be asked. A letter that is only gone from the list says nothing, because it can also have been left out. A follow-up says nothing either when its first letter was in the same send, because upstream counts both as sent with the first one. And a refused address says nothing about a follow-up: upstream then takes all letters of the request off its list, and one of them may have gone before.

**If the result names a letter that was not to go** as the one that it was at, it is not known which one it was, so all that it does not tell of stay open.

**A result that comes late still counts,** for the letters that nobody has said anything about. What the person said is never changed by it.

## What went

The end of a send saves, in one step: what became of each letter, the letters that went with their address and time, how often the mail server was tried, and the entries of the audit trail. The job calls it before it reads upstream's record again.

**No letter is there twice.** After a cut-off, the record may have been read first, and that has no address and no time. Then these are filled in, and no second row is made. Letters of the same request that went before this send are never taken for it.

The text of a letter in doubt is deleted from `sending_letter` as soon as it is not in doubt any more. The letters that went are in `letter`, as before.

## At most 50 letters in a day

`lettersToday` says how many first letters may go now, and how many wait. **Answers and reminders are not held back by the number,** because they can be about a deadline, but they count. So do letters that the mail server refused. A day begins at midnight in the time zone of the operator.

- **One first letter a day can go above the limit** (the owner's decision of 31 December 2026). Upstream cannot send answers and reminders alone while a first letter waits. So if none is left for today, one approved first letter goes along with them. That makes at most 51 first letters in a day.
- **After that, an answer or reminder waits for the next day if it cannot go without another first letter.** `followUpsHeldBack` says how many, so that the screen can tell the person. It may then miss a deadline. If no first letter waits, for example because the person sets those aside, all of them still go.
- **The one more letter is stored with the send** when it begins, and counts like the tries: also for a send that was cut off, and for both days when it was over midnight. If the result says that no first letter was tried, it can be used again.
- **It counts rather too many than too few:** a send over midnight counts for both days, one that was cut off counts with all its letters, and refused letters count for each try that they may have had.
- What is held back needs another approval. Nothing goes by itself the next day.

## What it costs

- After a crash in the middle of a send, the person is asked about every letter of it that the record does not settle, not only about those of one batch. They answer for all in one list.
- The list is as good as the folder “Sent”. Some mail providers keep no copy there of letters that a program sends. The page says so, and names a letter that went for certain to compare with. Whoever cannot tell then chooses in a second list what counts, and one of the two can be wrong for each letter.
- One press now counts many letters as sent, or has them go again. The question before it is all that protects from a wrong one, because the answer cannot be taken back.
- Whoever has a letter in doubt cannot change their details at upstream until they have said something. New letters wait then too, because they would have the old details.
- After a crash, two things have to be said: an admin says that the folder can be used ([0012](0012-no-job-on-another-copy.md)), and the owner of the person says what became of the letters.
- A damaged row of a send stops the jobs of this person until it is repaired.
- The person is also asked about an answer or reminder whose address may have been refused. They may find a message about it in their mailbox.
- The time of a letter that went is the time at which its send ended. Upstream has only the day.
- The database and the folders of the people have to be restored from the same moment, as before ([0012](0012-no-job-on-another-copy.md)).

## Not chosen

- **The version of the read model as the version of the list.** Every look for replies changes it, so a page would often be out of date with the same letters on it.
- **Marking only the letters of one batch as open.** Upstream sends its batches inside one call of the adapter, and all answers go with the first one. More questions after a crash are better than a letter that nobody asks about.
- **Asking nothing and never sending such a letter again.** A company would then not be written to, and nobody would know.
- **Sending it again by itself.** It could arrive twice, which the owner has ruled out since #12.
- **Holding back everything above the limit.** An answer that is a day late can cost the person their request.
- **One more first letter with each press.** With a new answer each time, any number could go in a day.
