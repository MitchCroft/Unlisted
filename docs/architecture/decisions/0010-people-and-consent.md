# 0010. A person is saved, then gets a folder, and a consent stands for the details it was given for

**Status:** accepted, 29 Dec 2026 (#167). The points under "For the owner" are the safe choice until the owner decides otherwise.

**Decision.** `People` in `packages/core` is the only way for a request to see or change a person. It asks `AccessService` first: `view` to look, `manage` to change anything or to give a consent. The person and their consent are saved in one transaction. Then the person gets a folder. Consents are rows of their own, which are only added.

**A person is never half made.** The folder is on a disk and the person in a database, so there is no single step for both.

- The column `folder_made_at` says whether a folder was made. Only `KnownPeople.recordFolder` fills it, and nothing empties it. No job can open the folder of a person without it, so nothing has been sent for them. The one exception, an older database that was restored, is in isolation rule 1 of [the design](../../design.md).
- If the app stops before the person is saved, nobody is there. If it stops later, the person is there with their details and consent, and the next start makes the folder.
- If the folder cannot be made, the person is removed again, in one statement that spares a person whose folder was recorded in the meantime. If that fails too, they stay until the next start.
- A start never removes anybody. If it cannot make a folder, the log says so, and the next start tries again.

**The same person is added once.** An account that adds somebody with the same name and address as a person it already owns gets that one back. Two folders for one person would mean two letters to every broker. The check and the save are one step, also for two requests at the same moment: SQLite lets one write at a time, and on Postgres the requests of one account wait for each other. Only the account's own people are compared, so nobody learns whom others have added.

**What a consent is.** It holds the account that gave it, the time, whether it was given for oneself or as a parent or guardian, and the whole text that was shown.

- It names the account without a foreign key, as the audit trail does, so it stays known when the account is deleted. It goes only when the person is deleted.
- The whole text is stored and not its version number. A number says nothing once the text in the app has changed. The text has no personal data in it.
- Triggers in both databases refuse to change or replace a consent. `drizzle-kit` knows no triggers, so they are written by hand in the migration. A later migration that rebuilds the table has to make them again; a test fails if it does not.

**What a changed profile means for it.** Every change of what letters state adds one to `profile_version`, and a consent holds the version it was given for. It counts only while that is the current one. So after a change nothing may be sent until somebody agrees again, which can be done in the same step. The old consent stays as it was. The name in the app, the starting set and the review mode are in no letter, so they can change without it. Saving the same details again changes nothing.

A change or a consent also names the version that was on the screen. If somebody else has changed the details since, nothing is saved, and the person sees the new ones first.

**For the owner.**

- Whether a small change, such as another town, should also need a new consent. Now it does.
- Whether a delegate with the right `manage` may consent for the person. Now they can, and the record names them. Delegates come in phase 2.
- That the same person cannot be added twice by one account, even on purpose.

**Alternatives considered.**

- **Only an audit entry for a consent.** The audit trail may be shortened, and then nobody could show that there was one.
- **A flag that is set back when the details change.** It would lose who agreed to the earlier letters.
- **The folder first, then the person.** A crash would leave folders that nobody owns, and the rule is that a folder is made only for a person the database knows.
