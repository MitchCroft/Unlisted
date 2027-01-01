# 0029. Reading what companies answer: three ways for the texts, and reminders that wait for a look

**Status:** accepted, 31 Dec 2026 (#459), with the job "Check now" and the answers that somebody pastes added on 1 Jan 2027 (#183). Both choices are the owner's.

## Three ways for the texts

**Decision.** The owner of a person chooses how the text of what companies write gets into the app (`person.reply_texts`):

| Way                         | Who reads the text in the mailbox | What the app keeps                                                                                                       |
| --------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `read-by-the-app` (default) | The app                           | The text beside its request, for the time that the person chooses, 12 months by default ([0013](0013-stored-replies.md)) |
| `pasted`                    | The person                        | Only what they paste, and the texts that are there                                                                       |
| `nothing`                   | The person                        | No text. Those that are there are deleted, after a yes                                                                   |

- **It is about the texts only.** Upstream looks into the mailbox in all three ways, because it has to know who answered. That a company answered, and what upstream took it to mean, stays as well ([0013](0013-stored-replies.md)).
- **The server decides, and not the page.** Whatever stores or fetches a text asks for the way as it is at that moment, so a job that was queued before the change keeps to the new one.
- **Only the owner of the person can choose.** The texts are what companies wrote to them. A helper gets `only-the-owner`.
- **"Nothing" asks first,** with the number of texts, and counts only for that many. If one more has come since, it asks again. The change and the number are in the audit trail, never what a text said.
- **A choice that is damaged counts as "nothing"** until somebody chooses again: the app fetches and keeps no text, and the log has it (`JOB-08`).
- **Before this, there was a switch with on and off.** An upgrade makes `read-by-the-app` of on and `nothing` of off, so nobody's texts are kept against what they chose.

## A look that failed holds reminders back

**The problem.** A reminder says "you have not answered". If the last look into the mailbox failed, nobody knows whether that is true.

**Decision.** `mailbox_look` has one row for each person, about their last look: when it began, whether it got to its end, and why not. While it did not, **no reminder and no final notice goes.** That ends with a look that works, or when the owner says "I looked myself, there is no answer".

| Where                     | What happens while they wait                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `prepare`                 | First letters are written, and no new reminder. Upstream has a step of its own for reminders, and the adapter leaves it out              |
| The page with the letters | `remindersWait` says so, beside each letter's own kind                                                                                   |
| An approval               | Refused with `look-failed` if a reminder or a final notice is to go. With those set aside, the others can go                             |
| The job that sends        | Asks again before each call of the removal tool ([0028](0028-the-job-that-sends.md)), so a look that fails after the approval counts too |

- **Why the other letters wait too,** until the reminder is set aside: upstream sends everything that waits, and cannot hold one letter back. It can only leave it out. A reminder that was set aside stays away until the owner undoes that on the page of the company (#289).
- **The row is saved before the mailbox is opened, as a look that did not get to its end.** So a look that was cut off, also by a power cut, counts as one that failed. Nothing has to run afterwards for that.
- **"I looked myself" is for one failed look,** and names it (`failedLook` of the page with the letters). If another look has begun since, or this one is still on, it does not count, and the answer is `another-look`: a company may have answered after the owner looked. The next look that fails makes them wait again. Only the owner can say it: a helper does not see that mailbox, and only the owner lets letters go.
- **Nothing waits for somebody without a mailbox in the app.** They send by hand and look themselves. Nothing waits either as long as nobody has looked yet.
- **What is damaged there counts as a look that failed,** so that no reminder goes by mistake. The next look repairs it, and so does "I looked myself" when its time is damaged.
- **While a look is on, nothing says that it failed.** The page has no `failedLook` then, and the refusal says that the last look has not got to its end.
- **It holds nothing of any mail:** no sender, no subject, only counts, times and a word from the fixed list of [0023](0023-why-a-job-failed.md).

## "Check now"

**Decision.** `read_replies` (`ReadReplies` in `packages/core/src/reading`) looks into the mailbox once. It sends nothing, changes nothing there, and nothing tries it again by itself. So a password that is refused is used once.

| Step                                                                                                                   | If the app ends right after it                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Opens the mailbox that passed its test, and notes that a look has begun                                             | Reminders wait. The next look does everything                                                                                                                         |
| 2. Upstream reads the mailbox and writes down what each mail means                                                     | The record has it. The next start, or an admin after "use what is there", tells people what is new. The next look stores these replies with "read it in your mailbox" |
| 3. Stores one reply for each line of the record that tells of one, and which requests had a mail that upstream doubted | The replies are there with "the text comes with the next look"                                                                                                        |
| 4. The text program gets the mails whose text is missing, in a second sign-in                                          | As after step 3                                                                                                                                                       |
| 5. Stores the texts that surely belong to one reply                                                                    | All is there. Only the note that the look got to its end is missing, so reminders wait                                                                                |
| 6. Notes that the look got to its end, and how many mails nobody could place                                           | `AfterJobs` tells what is new, at the next start at the latest ([0026](0026-the-list-and-what-people-are-told.md))                                                    |

**What came is known from the record, and not from the answer of upstream.** The history of a request only grows, and upstream writes one line for each reply that it acted on. A stored reply has the place of its line and a hash of it, and no two replies have the same one. So "what is still to do" is the lines without a stored reply, also after a crash, and a second look stores nothing twice. Only its text can be missing then (see below). What people are told comes from the same lines: `reply_received` when nothing is asked of them, and `action_needed` for a link to open and for a reply that somebody has to read.

**A text goes to a request only if it surely belongs there.** The line says that a company answered, and the mailbox has mails. They are matched in `match-texts.ts`:

- The mail names the request in its subject, or answers a letter of it ([0022](0022-text-of-replies.md)).
- Its sender has the address of the company, or one below a domain that upstream takes answers of this company from (`UpstreamRequest.answersFrom`).
- There are exactly as many such mails as replies of this request that wait for a text. They go to them in the order in which upstream reads mail. With more or fewer, none of these replies gets a text.
- No two mails with the same id. Nobody can tell which of them the answer is about.
- Upstream doubted no mail about this request, and the app knows that.

Everything else says "read it in your mailbox". A wrong text beside a request is worse than none, because somebody acts on it.

**A mail that names the request only in its text** ([0022](0022-text-of-replies.md), [#474](https://github.com/MitchCroft/Unlisted/issues/474)) has to fit more than that, and only the owner of the person gets its text (`reply.for_owner_only`):

- One reply of the request waits for a text, and this look brought it and the mail. So there is no second try when the text could not be fetched at once.
- No other mail that the app looked for names the request, whoever wrote it, and the app got to all mail.
- Its sender is at a domain of the company itself (`AnswersFrom.ownDomains`). A service that answers for many companies does not count, and neither does an address where anybody can have one.
- No letter of the request ever came back.

The server leaves the text out of every answer to a helper, in `Replies`, through which all of them go. The owner sees who wrote it, and that only the text names the request. Two more things could tell a helper something of it:

- **The company's own number for the request.** The removal tool takes it from the mail, and the record does not say from which one. So no helper gets it, in the history or under "Details for experts", while there is such a reply to the request, or a damaged one that can be such a reply.
- **"These two may be the same answer"** is worked out for a helper only from the texts that they may see.

A helper still sees what the removal tool made of the mail, such as the state of the request or a new address of the company. When an answer is added whose words are those of such a text, the app refuses it also for a helper, because the tool would count it twice. That tells the helper that the words are the same. When the text of such a mail was not fetched, the app does not know that it is one, and the number stays ([#379](https://github.com/MitchCroft/Unlisted/issues/379)).

**A doubt counts for every later look as well.** Upstream names a mail that it does not take for an answer only in the look that reads it, and the texts can come later: after a lost connection, or because there are more than 300. So step 3 stores the doubt together with the replies, as a row in `seen_mail` ([0013](0013-stored-replies.md)), and the replies of that request which wait for a text get none any more. When upstream stopped early, or the app ended between step 2 and step 3, nobody knows whether there was a doubt. Then none of the mails that upstream read in that look is ever shown.

**This gives fewer texts than the plan.** The plan compared only senders and numbers. Here, any other mail of the same company in the same look, such as a newsletter, takes the text away from the replies of that company for good, and so does a stranger who names the request. The person reads these answers in their mailbox.

**Mail that belongs to no request.** The app stores how many there were. Their subjects can be about anything, so they stay in memory (`UnclearMail`) for a day at most, or until the next look, and only the owner of the person gets them. They are in no table, log or error. After a restart there is only the number.

**What a look may cost**

| Limit                                                      | Why                                                                                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3 looks at once, then one each 20 minutes, for each person | Each look signs in, and some providers lock an account after many. They count apart from other jobs                                                                                                                      |
| One that waits or is on is given back, not doubled         | Two presses, or two people, make one look                                                                                                                                                                                |
| 20 minutes for upstream                                    | 2,000 mails that name a request took 208 seconds, measured on loopback. A real mail server is much slower                                                                                                                |
| 300 mails for texts in a look, 100 in each sign-in         | The rest comes with the next look. Nothing new starts after 24 of the 30 minutes of a job                                                                                                                                |
| 3 tries for a mail that the server does not give           | Then it is "read it in your mailbox", so that it does not take the place of others for ever. A connection that ends counts only for the mail at which it ended, and a program that failed for all that it did not get to |

**Who gets what.** Only this job gets the part of upstream that reads mail and the program for the texts, and it gets nothing that sends. With `pasted` and `nothing`, the text program is not started and nobody signs in for it. Once the mailbox is removed from the app, a reply that still waited for its text says "read it in your mailbox". Before the set-up of a person is finished, nobody looks into their mailbox at all.

## "Add an answer"

**The problem.** Companies also answer by post or by phone, and some mail is in a spam folder that nobody reads. Upstream can take such a text, but what it makes of it counts at once, and a second demand for an ID can make it write a final notice.

**Decision.** The person pastes the text beside the request that it answers. A job `act` with `add-reply` gives it to upstream **once**, and nothing tries it again by itself.

| Step                                                                                                             | If the app ends right after it                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1. The route checks the text, and stores it in `pasted_reply` in one step with its job (`SendingRepository.act`) | Both are there and the job runs, or none is and the person adds it again. A text never waits without a job            |
| 2. The job takes the text out. In the same step it is deleted, and a mark of its words stays                     | Nobody has the text any more. The next job finds no new reply in the record, so it can be pasted again                |
| 3. Upstream gets it, and writes down what it means                                                               | The next job finds one reply more than before, and stores it without the words. The same text is refused from then on |
| 4. The reply is stored with its words, if the person wants texts to be kept                                      | Only the mark is open, and the next job closes it. The reply is there once                                            |

**What became of a text is known from the record.** The mark (`pasted:…` in `seen_mail`) has the number of replies that upstream knew before. Before each job that could add a reply, the app looks at the marks that are still open: one reply more means that it was noted.

**The same words for the same request are refused** once they were noted, while a job waits or runs for them, and when they are the kept text of a mail. Spaces, line breaks and capital letters make no difference. Someone who changes a word can still add it twice, and so can someone whose text from the mailbox was never fetched. If the same text is there from both ways, the history says that both may be the same (`mayBeTwice`). That also holds for words that somebody pasted beside a reply from the mailbox.

**Page breaks** in a text count as line breaks, because a scan has them. The server changes them before it stores or compares a text. Every other control character is refused.

**A letter that still waits.** Upstream takes any answer as proof that the letter went. So the app refuses the answer with `still-waits`, and the page asks "Did you send this yourself?" (#268). Only a yes with the fingerprint of exactly that letter marks it as sent, in the same job and before the answer. If the letter is another one by then, nothing is marked and nothing is noted.

**A text that names only requests to other companies** is refused with `which-request` and those requests.

**Where the text is.** In `pasted_reply` until its job has it, and then beside the reply, as long as texts from the mailbox. With `nothing` it is only in the first place, and only until the job. It is in no log, no error, no audit entry and no argument of a job. Both tables go with the person. Where a deleted text can still be is in [0013](0013-stored-replies.md).

**Words beside a reply** (`pasteReplyText`) are only for the history. Upstream never gets them. They can be written again, and never take the place of a text from the mailbox. The page has "Change the text" for that, also below an answer that somebody added, and says that the request stays as it is (#529). A change names the words that it replaces by their hash (`textMark`). If others are there by now, it is refused with `text-changed`, and the page shows those before anybody can replace them.

## Forms

**Decision.** Only upstream knows the page of a form and what to enter there, and no request may start upstream. So each job that can change which forms wait (`prepare`, `read_replies`, `act`) lists them at its end (`ListWaitingForms`), and `waiting_form` keeps them for the page of the request. Each has the fingerprint of its text. If another text waits by now, the page shows no form until the next such job. If they cannot be listed, the job ends as it would have, and the log has a warning.

- **"I submitted it"** marks the form as sent, **"it does not work"** and **"it asks for more"** put it on hold, and **"try again"** takes that back. Each is about the form that was on the screen.
- **"It asks for my ID" can be said once for a request.** The second time could bring a final notice, as if the company had asked twice. The app knows it from the history.
- **"It does not work" and "it asks for more" can each be told once.** Upstream refuses the same one again after the letter about it went, also when the company asks for its form again. So the page does not offer it then, and says that the company was told.
- **What the person says is no reply of the company.** When the request went before and the company has an address, upstream also notes a "Reply: …" for it. The app leaves that line out: it is no stored reply, it counts as no new one and it raises no message. The history shows only that the form demands an ID.

**Not chosen**

- **Showing beforehand what upstream makes of a text.** It always writes down what it is given. A trial on a copy of the folder would work, and is not worth it now.
- **Giving the text to the job as an argument.** What a job was about stays in the list of runs, and no personal data may be there.
- **Trying again after a crash.** Nobody has the text then, and a second demand is worse than a missing note.
- **Storing the replies from the result of the job** (`JobResult.happened`). That is lost when the app ends in between.
- **Showing a text that probably belongs to a request,** with a mark. Nobody reads marks, and a wrong text can be an order or an invoice.
- **Saving the subjects of other mail** until somebody has looked. They are about the private life of the person, and a backup would keep them.
