# 0010. A person is saved, then gets a folder, and a consent stands for the details it was given for

**Status:** accepted, 29 Dec 2026 (#167), and what it says about damage and hidden characters completed on 30 Dec (#317). Taking a consent back (#295) and the yes to more companies (#296) were added on 30 Dec, as the owner decided them. The points under "For the owner" are decided for now only, until the owner says otherwise, except the second and the fourth, which are decided.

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

**What a changed profile means for it.** Every change of what letters state gives them the next `profile_version` that no consent names, and a consent holds the version it was given for. It counts only while that is the current one. So after a change nothing may be sent until the owner agrees again, which can be done in the same step. The old consent stays as it was. The name in the app, the starting set, the switch for sellers of work contact details and the review mode are in no letter, so they can change without it. Two of them need a yes of their own (below). Saving the same details again changes nothing.

A change or a consent also names the version that was on the screen. If somebody else has changed the details since, nothing is saved, and the person sees the new ones first.

**More companies need a yes, and no new consent.** Two settings decide how many companies get the name and address: the starting set (people-search sites, or all brokers) and `work_contacts`, whether those are written to as well that sell the contact details of people at work. Everybody starts with the fewest, also a person from before there was the switch.

- _What is asked._ Whoever chooses more gets the answer `confirm-more-companies`, and nothing is saved. The screen says how many more companies that is. After a yes, the same is sent again with that number and the settings it was for. Adding a person with more than the fewest works the same way. The consent still counts, because the letters say the same.
- _Whose number._ The server counts, and the browser only names the number that it showed. If the two differ, nobody said yes to the right one, and the screen asks again. The routes do that (#171). `People` knows no numbers.
- _Who._ Only the account that owns the person. A helper with `manage` gets `only-owner-adds-companies` (#309), and it is no permission that can be given (#356).
- _Going back._ Fewer companies need no yes, and a helper with `manage` can choose them too. A helper's old screen cannot undo that: a choice for the most companies that was there already is not saved again, so it does not come back when somebody else goes back to fewer at the same moment. Letters that are written already stay in the queue and wait for approval, except those to sellers of work contact details, which upstream throws away (#398).
- _For which details._ The yes names the version of the details that was on the screen, as a consent does. If they are other ones by then, nothing is saved, because another place has another number. A yes that names no version does not count.
- _After a move._ When the place changes, both settings go back to the fewest, whoever makes the change and in the same step as the change. A yes counts for the place it was given for. All brokers are about 700 to 800 companies in most places and none in China, Hong Kong, Macao and Taiwan, so a yes to none in Hong Kong would otherwise be one to 750 in the UK. The screen says that the choice went back, and asks the owner again with the number for the new place (#171, #177). The first details of a person without any count as a move. Within a place, such as another town, both settings stay.
- _What is kept of the yes._ Only the setting. That somebody said yes, when and to which number is for the audit trail, which nothing writes to yet (#171).

**Taking it back.** From then on nothing may be sent in the person's name, neither letters nor reminders nor answers, until somebody agrees again. Replies are still read. The owner of this project decided that (#295), because a letter that is out cannot be called back, and its answer may still matter.

- _Who._ The account that owns the person, always. Somebody with whom the person is shared, only when the owner gave them the permission `take-back-consent`. Nobody else, also not an admin. Neither `view` nor `manage` includes it, and somebody with either can have it. Only the owner can agree again, and that is no permission that can be given.
- _A roundabout way._ Somebody with `manage` can still change a detail, which ends the consent as well. The owner of this project knows this, and it stays.
- _How._ One step adds a row to `consent_taken_back`, with who and when, and gives the details the next `profile_version`, although they are the same. The row is for the history. The version makes sure that the consent does not count: whatever was shown, agreed to or approved before then has another version. So a screen that was open before cannot bring the consent back, and neither can a batch that was approved before.
- _From when._ A stop counts before the next batch. A batch that is on its way already still goes: up to 10 first letters, and with them all reminders and all answers that wait. There is no limit on those two, and reminders come due together, so they can be many. Nothing sends yet. The jobs that will have to look at the consent before each batch, and the screen has to say that some letters may be on their way (#178, #24). Upstream records each letter as it goes, so only one is in doubt when a batch is cut off. A stop could therefore end a batch in the pause between two letters too, with the means of #364. That is planned with #364.
- It needs no version from the screen, because it only ever stops something. The second of two at the same moment changes nothing.
- On Postgres an upgrade makes new tables in the first schema of the search path, so `consent` can be in another schema than `person`. A migration that refers to it must leave out `public`, which `drizzle-kit` writes.
- The triggers of `consent` protect this table too. For a migration that rebuilds `person` on SQLite, `consent_taken_back_not_deleted` is a second trigger to drop and make again.

**Damage and a consent that was taken back.** One damaged value never makes it count again, because two things say so, and they are in different rows. If the version of the details goes back to that consent, the record says that it was taken back, so the two contradict each other. A stop also ends every consent from before it: if one of those gets the version of the details as they are now, the record of the later one contradicts it. The person then counts as one who cannot be read: nothing is sent, the log names the column, and entering the details again repairs it. A new consent always gets a number that no such record names, so a damaged record cannot stop somebody from agreeing again.

A consent cannot come together with such a repair. A person who cannot be read has no version to show, so nothing would say when the screen was opened, and the consent may have been taken back since. The app asks for it once the details are saved.

A stop while the person cannot be read saves nothing, because nobody can tell what it would end. Nothing is sent then anyway, and after the repair in the app no earlier consent counts. Only if somebody puts the damaged value right in the database by hand, the old consent counts again.

**Permissions for one helper.** `person_permission` has one row for each person, account and permission. It belongs to the row in `person_access` and goes with it, so somebody with whom a person is shared again starts with none. The access check is asked for one action by its name, and not for a bundle. A name that this version of the app does not know allows nothing, whoever stored it, and a damaged one allows nothing either. If the right itself is damaged or unknown, all of that share allows nothing. The database does not check the names, so another permission needs a name in `PersonPermission` and in the access check, and no migration. Today there is only this one. #356 adds the others that the owner confirmed.

**What the record cannot show.**

- The old details are not kept. The record says that somebody agreed to version 1 and when, and not what version 1 said. What letters said is in the person's folder.
- So the app cannot notice one kind of damage: a wrong version that makes an old consent fit the details as they are now, when nobody has agreed to later ones. That is so when the version of the details went back to the one that was agreed to, or when the version of a consent became the current one. The old consent then counts, although nobody agreed to these details. One from before a stop does not.
- Once an account is deleted, "who" is only its random id. Nothing says any more whose account that was.
- Deleting a person deletes their consents too. After that, nobody can show that there was one.

**One damaged record.** SQLite takes any text in any column, and both databases take any JSON for the other addresses. A person of whom something cannot be read hides nobody else: the list has the others, and the id of this one apart. The log has one entry with the id, the table and the column, and no value. Their id is random, and without it nobody could find the record. A database that does not answer is something else, and still fails the whole list.

Damage in an id, in who owns the person, or in the right that somebody was given is different, because then nobody can tell who may see the person. The access check does not guess. The person is missing from the list, nobody whom it concerns can open them, and the app cannot repair it. When only one helper's right is damaged, that is this helper alone. All others stay on the list, and the account can still add and correct people. The log has one entry for each account that asks for its list, with the column and the number of people, and no id. A right that the app does not know counts as damaged too.

Entering the details again repairs the record. It gets a new version that no consent names, so no earlier consent counts, whatever the damaged value was. The settings become those of a new person, because one of them may be the damaged value and nobody could see it. The owner, the rights of others, the folder and the consents stay. One thing cannot be repaired: a consent that is damaged stays so, because consents never change, and with most kinds of damage the list of that person's consents cannot be shown then. Once the details were entered again it is in nobody's way: the owner can agree to them, and that consent counts.

**For the owner.** What the app does, and why:

1. **Every change of the details needs a new consent,** also a small one such as another town. For now, because it is the safe side: no letter says anything that nobody agreed to. The price is one more question after a correction.
2. **Only the account that owns the person can consent,** also as a parent or guardian. Somebody with the right `manage` can change the details, which ends the consent, and then the owner has to agree. The owner of this project decided on 29 and 30 December that it stays so when sharing is built (#309, #295). It is the safe side: nobody can agree to letters in the name of somebody whom they only help. A helper is often neither the person nor their guardian, so the two answers that a consent can hold would not be true for them. The same goes for the yes to more companies.
3. **One account cannot have the same person twice, even on purpose,** with the exception above. For now, because two folders mean two letters to each broker. It is not a question of safety alone: two people who really have the same name and address cannot both be added by one account.
4. **Going from people-search sites to all brokers needs a yes to the number of companies, and no new consent.** About 700 companies instead of 40 then get the name and address, and the letters say the same. The owner of this project decided that on 29 December (#296), also for sellers of work contact details. A whole new consent would be stricter. It would also ask again about everything that did not change. After a move the app starts again with the fewest and asks once more, because the owner said yes to the number for the old place.

**Alternatives considered.**

- **Only an audit entry for a consent.** The audit trail may be shortened, and then nobody could show that there was one.
- **A flag that is set back when the details change.** It would lose who agreed to the earlier letters.
- **The folder first, then the person.** A crash would leave folders that nobody owns, and the rule is that a folder is made only for a person the database knows.
- **Columns in `consent` that say that it was taken back.** The rows would then have to change, and that nothing in them ever changes is what makes them a record.
- **Only the row in `consent_taken_back`, with the same version of the details.** One damaged number would bring the consent back, and every screen and approval from before would still fit.
- **Keeping the yes to more companies in a table of its own, as a consent.** The consent already says that letters go in the person's name, and the number says nothing any more once the list of brokers has changed. The audit trail is enough for it.
- **Keeping the choice after a move to a place with the same number.** Of all pairs of places, one in thirteen has the same numbers, such as Colorado and Utah. `People` knows no numbers, and they change with an update of the list. One rule for every move and for both settings is easier to explain. The price is one more question after such a move.
- **A column for each permission.** Each new one would need a migration on both databases.
- **Keeping every version of the details.** It would show what somebody agreed to. It would also keep names and addresses that were corrected, for as long as the person is there.
