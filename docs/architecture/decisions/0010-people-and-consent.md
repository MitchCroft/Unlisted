# 0010. A person is saved, then gets a folder, and a consent stands for the details it was given for

**Status:** accepted, 29 Dec 2026 (#167), and what it says about damage and hidden characters completed on 30 Dec (#317). The four points under "For the owner" are decided for now only, until the owner says otherwise.

**Decision.** `People` in `packages/core` is the only way for a request to see or change a person. It asks `AccessService` first: `view` to look, `manage` to change anything. Only the account that owns the person can give a consent. The person and their consent are saved in one transaction. Then the person gets a folder. Consents are rows of their own, which are only added.

**A person is never half made.** The folder is on a disk and the person in a database, so there is no single step for both.

- The column `folder_made_at` says whether a folder was made. Only `KnownPeople.recordFolder` fills it, and nothing empties it. No job can open the folder of a person without it, so nothing has been sent for them. The one exception, an older database that was restored, is in isolation rule 1 of [the design](../../design.md).
- If the app stops before the person is saved, nobody is there. If it stops later, the person is there with their details and consent, and the next start makes the folder.
- If the folder cannot be made, the person is removed again, in one statement that spares a person whose folder was recorded in the meantime. If that fails too, they stay until the next start.
- A start never removes anybody. If it cannot make a folder, the log says so, and the next start tries again.

**The same person is there once.** An account that adds somebody with the same name and address as a person it already owns gets that one back. When the owner changes the details of one person so that they would be the same as another, nothing is saved, and the answer names the other one. Two folders for one person would mean two letters to every broker. The check and the save are one step, also for two requests at the same moment: SQLite lets one write at a time, and on Postgres the requests of one account wait for each other. Capitals make no difference, and neither do characters that only format a text or that Unicode says to show as nothing. They stay in the name, because some languages need them.

Only the account's own people are compared, and only when the owner makes the change. When somebody with whom the person is shared makes it, nobody is compared, because a refusal would tell them whom else the owner has. So a helper can still make two people the same. The owner then sees both, and can correct either of them.

**What a consent is.** It holds the account that gave it, the time, whether it was given for oneself or as a parent or guardian, and the whole text that was shown.

- It names the account without a foreign key, as the audit trail does, so the id stays when the account is deleted.
- The whole text is stored and not its version number. A number says nothing once the text in the app has changed. The text has no personal data in it.
- Triggers in both databases refuse to change or replace a consent, and to delete one while the person is there. `drizzle-kit` knows no triggers, so they are written by hand in the migration. A later migration that rebuilds the table has to make them again; a test fails if it does not.
- A later migration that rebuilds `person` on SQLite has to drop the trigger `consent_not_deleted` first and make it again at the end. The trigger names `person`, so SQLite refuses to give the new table that name while it is there. The migration then fails and is undone.

**What a changed profile means for it.** Every change of what letters state gives them the next `profile_version` that no consent names, and a consent holds the version it was given for. It counts only while that is the current one. So after a change nothing may be sent until the owner agrees again, which can be done in the same step. The old consent stays as it was. The name in the app, the starting set and the review mode are in no letter, so they can change without it. Saving the same details again changes nothing.

A change or a consent also names the version that was on the screen. If somebody else has changed the details since, nothing is saved, and the person sees the new ones first.

**What the record cannot show.**

- The old details are not kept. The record says that somebody agreed to version 1 and when, and not what version 1 said. What letters said is in the person's folder.
- So the app cannot notice one kind of damage: a wrong version that makes an old consent fit the details as they are now, when nobody has agreed to later ones. That is so when the version of the details went back to the one that was agreed to, or when the version of a consent became the current one. The old consent then counts, although nobody agreed to these details.
- Once an account is deleted, "who" is only its random id. Nothing says any more whose account that was.
- Deleting a person deletes their consents too. After that, nobody can show that there was one.

**One damaged record.** SQLite takes any text in any column, and both databases take any JSON for the other addresses. A person of whom something cannot be read hides nobody else: the list has the others, and the id of this one apart. The log has one entry with the id, the table and the column, and no value. Their id is random, and without it nobody could find the record. A database that does not answer is something else, and still fails the whole list.

Damage in an id, in who owns the person, or in the right that somebody was given is different, because then nobody can tell who may see the person. The access check does not guess. The person is missing from the list, nobody whom it concerns can open them, and the app cannot repair it. When only one helper's right is damaged, that is this helper alone. All others stay on the list, and the account can still add and correct people. The log has one entry for each account that asks for its list, with the column and the number of people, and no id. A right that the app does not know counts as damaged too.

Entering the details again repairs the record. It gets a new version that no consent names, so no earlier consent counts, whatever the damaged value was. The settings become those of a new person, because one of them may be the damaged value and nobody could see it. The owner, the rights of others, the folder and the consents stay. One thing cannot be repaired: a consent that is damaged stays so, because consents never change, and with most kinds of damage the list of that person's consents cannot be shown then. Once the details were entered again it is in nobody's way: the owner can agree to them, and that consent counts.

**For the owner.** What the app does for now, and why:

1. **Every change of the details needs a new consent,** also a small one such as another town. For now, because it is the safe side: no letter says anything that nobody agreed to. The price is one more question after a correction.
2. **Only the account that owns the person can consent,** also as a parent or guardian. Somebody with the right `manage` can change the details, which ends the consent, and then the owner has to agree. For now, because it is the safe side: nobody can agree to letters in the name of somebody whom they only help. A helper is often neither the person nor their guardian, so the two answers that a consent can hold would not be true for them. #309 asks what should be possible when sharing is built, and what the rights `view` and `manage` allow. One of its questions is about choice 4: a helper with `manage` can switch the person to all brokers, and the owner's consent still counts.
3. **One account cannot have the same person twice, even on purpose,** with the exception above. For now, because two folders mean two letters to each broker. It is not a question of safety alone: two people who really have the same name and address cannot both be added by one account.
4. **Going from people-search sites to all brokers needs no new consent.** This is not the safe side. It is so for now because the letters say the same and somebody looks at each batch before it goes, but about 700 companies instead of 40 then get the name and address. A middle way is in #296: the screen says how many more companies that is, and asks for a yes.

**Alternatives considered.**

- **Only an audit entry for a consent.** The audit trail may be shortened, and then nobody could show that there was one.
- **A flag that is set back when the details change.** It would lose who agreed to the earlier letters.
- **The folder first, then the person.** A crash would leave folders that nobody owns, and the rule is that a folder is made only for a person the database knows.
- **Keeping every version of the details.** It would show what somebody agreed to. It would also keep names and addresses that were corrected, for as long as the person is there.
