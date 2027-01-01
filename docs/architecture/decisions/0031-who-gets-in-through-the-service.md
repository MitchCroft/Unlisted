# 0031. Which account somebody gets through the sign-in service

**Status:** accepted, 1 Jan 2027 (#159). The owner decided the rules (#15, #449, #455, #78). This page says how they are kept, and what follows from them.

**The problem.** The service only says who somebody is ([decision 0030](0030-signing-in-with-a-service.md)). The app has to say which account that is, whether they may come in, and whether they are an admin. A mistake gives one person the data of another, or leaves nobody who can manage the app.

**Decision.** `ServiceAccounts` in `packages/core/src/auth/external` answers with an account or with a reason. It knows no page, and starts no session by itself: whoever asks can hand in one that begins in the same step ([decision 0032](0032-the-way-through-the-service.md)). In this order:

1. **Can the app use what the service says?** An address that is none and a subject that a database cannot store are refused.
2. **Who is it?** The issuer and the subject say so, letter by letter, and nothing else does.
3. **May they come in?** The two groups decide, each time. A disabled account stays out, whatever they say.
4. **Somebody new:** does an account have their address? Then nothing is made and nothing is connected, and that is a reason of its own. #449 builds on it. Otherwise they get an account if that is switched on, if nobody signs in with a password, or if they are to be [the first admin](#the-first-admin), and if their address passes the list of domains.

**All of it is one step in the database.** The repository looks for the account, asks the rules, and does what they say, together with the entries of the audit trail. The step takes turns with every other change of accounts ([decision 0017](0017-passwords-and-sessions.md)), also with one from another process. So somebody who comes twice at the same moment gets one account, and the last admin is still the last one when the right is taken. The rules are a function without a database, so they are in one place for SQLite, Postgres and the tests.

## The groups

- **No groups in the answer, although one is set, changes nothing.** The person is refused, but keeps their sessions and their right. The service may have a fault, and then everybody would lose them at once.
- **Whoever is in neither group any more** is refused, and their open sessions end at that moment. If a group for admins is set, they also lose that right.
- **Without a group for admins, the service changes no right.** Admins are made in the app then.
- **The last admin who can sign in keeps the right,** and the log says so (`SIGNIN-04`). Whether they come in is another matter: the groups alone decide that.
- **All this happens at a sign-in, and about every 15 minutes while somebody is signed in** ([decision 0033](0033-sessions-follow-the-service.md)). To keep somebody out at once, disable the account in the app.

## The first admin

The first person of the group for admins who signs in becomes the first admin. With the one-time code it is a race, and the database lets one of the two through.

**They get an account for that also when accounts are not made automatically,** and when that is switched off in so many words. The owner decided this on 1 January 2027 ([#164](https://github.com/MitchCroft/Unlisted/issues/164)). Otherwise the service could not give a new app its admin. Only what the service says at this sign-in counts, and every other check stays: an address that has an account, the list of domains, and a confirmed address where there is such a list. Nobody else gets an account by it. Whether there is an admin is looked at in the step that makes the account, so of two who come at the same moment one gets it. An active admin counts even if nobody can sign in as them at the moment. Then the code from the log is the way in.

**A code ends when somebody new becomes an admin through the service,** because the app has its admin then, and the code can stand in a log for a long time. But it must still be the way back in on the day on which the service does not work. So a start makes one although there are admins from the service, and those who were there at that moment do not end it.

## Addresses

- **Two addresses are the same if `loginNameOf` says so,** and the app compares them itself. A database does not know the same rules: SQLite knows only the capitals of the letters A to Z.
- **A changed address is taken over only if the service vouches for it** (#455), and never if another account has it. Otherwise the old one stays, the person comes in all the same, and the log has a line.
- **An account with a password keeps its address,** because that is what somebody types to sign in. Only what the service said is noted with the identity.
- **The list of domains counts for new accounts only.** It wants an address that the service vouches for, at exactly one of these domains. `example.org` does not stand for `mail.example.org`.

## Text from outside

- **The subject is never made to fit.** It is refused if it is empty, has more than 255 characters (the most that the standard allows), a control character or half a character. If it were cut or cleaned, two people could become one.
- **The name is made to fit,** because nothing depends on it: one line, no characters that nobody sees or that turn the text around, 200 characters. Without a name that is left, it is the address. It counts once, when the account is made.

**What the app notes.** Each refusal is counted in the audit trail like a wrong password, with a word for its reason. The log has one line an hour for each reason, with a problem code (`SIGNIN-01` to `SIGNIN-06`) and without anything that says who it was.

**What is stored.** `identity` no longer belongs to a row of `auth_provider` (migration 0016), because the service is set in the environment. That table is empty and nothing uses it ([#515](https://github.com/MitchCroft/Unlisted/issues/515)).

**Limits that we know of**

- **Until #449 is there, somebody whose address has an account already cannot come in through the service.** They sign in with their password. If passwords are off, they cannot come in at all, also an admin. So an app that is in use should keep passwords on until then, and each start without them says how many accounts that concerns (`START-36`). The way back is to switch passwords on again.
- **An address that the service does not vouch for keeps others out too.** If somebody has an account with it, the real owner of the address gets none. Both come from the same service, so whoever runs it can put that right.
- **If the address of the service changes in the settings, everybody is somebody new to the app,** because the issuer is part of who they are. With the same email addresses, all of them are refused until #449 is there.

**Not chosen**

- **Connecting by the address at once.** Whoever can set an address at the service could then get into any account.
- **A unique address in the table of accounts.** The databases compare capitals in different ways, and accounts from before could already share one.
- **Two calls, one that looks and one that changes.** Between them, somebody else could take the address or stop being an admin.
