# 0027. A mailbox is saved first and tested by a job, and only a passed test of what is saved now counts

**Status:** accepted, 31 Dec 2026 (#173). The plan is the owner's. This says how it is stored and checked.

**Decision.** Saving a mailbox stores its settings and the encrypted password, and queues the job `test_mailbox` with the id of the mailbox and nothing else. The job signs in to send and to read, and leaves. What it found is stored beside the mailbox. The set-up of a person is finished only after a passed test, or when somebody chooses to send every letter by hand.

## Why a job

A test takes up to a minute, and only the worker may open a password. So a request never holds one that is stored: `Mailboxes`, which all routes go through, has no `CredentialReader`, and a lint rule keeps everything of the server that answers requests away from it. The price is that the page has to ask again until the test has ended, and that a test waits behind another job of the same person.

The test does not go through the checks around the other jobs (the copy of the folder, letters in doubt). It touches neither the folder nor upstream, and somebody whose jobs are stopped can still connect a mailbox.

## What a test does

- **For sending,** it is the check of [0014](0014-ask-the-mail-server-first.md) with the person's own address: nothing goes, and no company is named.
- **For reading,** it signs in and looks whether the chosen mailboxes are there ([0022](0022-text-of-replies.md)). It opens none of them, so no mail is marked as read and no reply is missed.
- Both ask `MailServerCheck` once more before they connect, as every job does.
- Sending comes first. When it does not work, reading is not tried, so a wrong password is used once.

**A mailbox that does not work is a result and no failed job.** The page shows it, and nobody gets a message.

## What counts

- **Only a test of what is saved now.** A result is stored only while the sealed password is the one that the job opened. It is sealed anew at each save, also when only the mailboxes to read change, so a test that began before does not count.
- **Refused passwords are counted** beside the result. After two, no test uses this password again, and the answer is `reconnect`: many providers lock an account after a few more. A new password begins again at none. A change of the mailboxes does not.
- **A mailbox counts as connected** when its last result is a pass. A job that sends or reads has to ask that first (`Mailboxes.isConnected`).

## Limits

A save, a press on "Test" and a change of the mailboxes each take one try: 10 at once for a person, 20 for an account and 60 for everybody together, and each comes back within an hour. The plan had the first two. The third is there because one person can have many accounts, and without it the app could be used to try passwords on somebody else's mail server. They are counted in memory, as those of the sign-in are.

**A server that cannot be used is refused only after a whole number of 3 seconds.** The words are the same for a name that nobody knows and for a server that is not allowed, and the time that the look took would have told them apart. The names of one account are looked up one after the other, so it cannot hold up the lookups of everybody.

## The end of the set-up

It is kept in `person.status`, which was always `active` and is `set-up` from then on, so the database did not change. A finished set-up stays finished when the mailbox is taken away: what is missing then is the mailbox, and the page about a person says so.

The job that writes the first letters is queued before the end is noted. If the app stops in between, the person presses once more. The other way round, nobody would write the letters.

## Other choices

- **Testing before saving** would keep a wrong password out of the database. But the password would have to be in the job, or the request would have to do the test by itself.
- **A new table for tests** would keep a history that nobody asked for.
