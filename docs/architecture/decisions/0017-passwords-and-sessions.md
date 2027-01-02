# 0017. How passwords, sign-ins and sessions are kept

**Status:** accepted, 31 Dec 2026 (#73). The owner decided the parts about admins and about counting failed sign-ins (#78, #423). The numbers are defaults and easy to change.

**Decision.** `account` says who somebody is, and has no password. `local_login` has the address and the hash of the password of those who sign in with one. `identity` has the accounts of a sign-in service. An account can have both, several or none. `session` has who is signed in. Every way to sign in starts its sessions in the same place (`Sessions`), so all of them end in the same way.

## Passwords

**argon2id with 64 MiB of memory, 3 passes and one thread,** a salt of 16 random bytes for each password, and a hash of 32 bytes. This is the second choice of RFC 9106, for when 2 GiB are too much, but with one thread and not four, so that one sign-in does not take four processors from everything else. OWASP asks for at least 19 MiB and 2 passes. Measured on a busy server: about 0.2 seconds for each. An estimate for a small computer at home: up to a second.

- The package is `@node-rs/argon2`. It is prebuilt for the systems that the app runs on, also for ARM and Alpine, so nothing is compiled during an installation.
- Two are worked out at once, which takes 128 MiB. Fifty more can wait. Whoever comes after that is asked to try again in a few seconds, which counts as nobody's failed try. The log says so once an hour at most. **Strangers can keep the queue full,** and then nobody new gets in: three visitors for a moment, and for longer about a hundred on a slow computer and several hundred on a fast one. Whoever is signed in goes on.
- What is stored names its settings, so a password from before a change of them still works. **If the settings are raised one day, hashes have to be made anew when somebody signs in.** Until then, a sign-in with an older hash takes less time than one with an address that nobody has, and that would tell who has an account.
- There is no extra secret in front of the hash ("pepper"). It would protect a stolen database only if the key was not stolen with it, and a lost key would lock everybody out.

**At least 12 characters and at most 256, and no other rule.** Length is what makes a password hard to guess. Rules about capitals and digits lead people to the same few patterns. The app does not look a password up in a list of known ones: such a list would have to come with the app, or the app would have to ask somebody on the internet. A short list of its own is suggested in #450.

**People sign in with their email address.** Capitals and spaces around it do not matter. Only `local_login` makes it unique: the address in `account` never says whose account it is, because a sign-in service can bring the same one. So adding an account looks at the addresses of all accounts too, in its own step, and refuses one that an account from the service has (#516). The one-time code for the first admin may make a second account for it, once somebody has said yes to that.

## An answer that tells nothing

A wrong password, an address that nobody has and a disabled account give the same answer. Each try looks for the address once and does the work of one hash: where there is none, against a fixed hash with the same settings. Whether the account is active is looked at only after that. So whoever does not have the password learns nothing, also not from the time.

## Limits against guessing

| Counted for                                                        | Failed tries at once | Then one more every |
| ------------------------------------------------------------------ | -------------------- | ------------------- |
| One address, by one visitor                                        | 5                    | 3 minutes           |
| Any addresses, by one visitor                                      | 20                   | 45 seconds          |
| One address, by all visitors who have not signed in with it before | 50                   | 18 seconds          |

- **Nobody is ever locked out for good.** That is what a stranger could do to somebody else. Once the guessing stops, there is a try again after 3 minutes at most, and trying on does not make a wait longer. A right password does not count.
- **One visitor** is an IPv4 address, or all IPv6 addresses that begin with the same 56 bits, which is what a home usually gets. A connection with more than that still counts as several: one with 48 bits is up to 256 visitors. To count by 48 bits would put up to 65,536 homes together where a provider gives each of them less.
- **What one stranger does keeps only that stranger waiting,** except when both count as the same visitor, such as in the same home, or behind one address that a provider shares between its customers.
- **The third limit** stops guessing at one person's password from many places. **Its price: strangers at about a dozen places are enough to use it up,** and one connection with very many IPv6 addresses can be that many. For as long as they go on, that person is told to wait each time they sign in from somewhere new, also with the right password. It does not count for somebody who has signed in from where they are in the last 30 days, and open sessions go on. A restart forgets who has. So a browser in which somebody has signed in gets a mark that counts everywhere, also after a restart ([decision 0021](0021-signing-in-over-http.md#a-known-browser)).
- They count what was typed, whether or not somebody has the address, so a wait tells nothing either.
- They are in the memory of the process, at most 10,000 of each kind, and never in the database. A restart clears them, and also who has signed in from where.

## Failed sign-ins in the audit trail

One entry with a count for each reason and each account when an hour is over, however often somebody tries. Entries stay for good, so one for each try would let a stranger fill the database. It is `login-refused-to-account` with the id of the account if the address belongs to one, and `login-refused` otherwise. The first one never says that this account did it, because nobody knows who it was. What was typed is nowhere: some people type their password where the address goes.

The count of the last hour is written when the app stops. After a crash it is missing.

## Sessions

- The browser gets 32 random bytes. The database has only their SHA-256, so nobody can sign in with what is in a copy of the database. A slow hash is of no use here, because nobody can try all random tokens.
- A session ends after 7 days without use and after 30 days in any case, when somebody signs out, when the account is disabled and when its password changes. The last two happen in the same step as the change.
- One account has at most 20 open sessions. With one more, the one that was not used for the longest time ends, in the same step as the sign-in (#476, decided by the owner). A browser that signs in again gives up its old session in that step too, so no other one ends for it.
- Whether the account is active and whether it is an admin is read with each request, so a change counts at once in all sessions.
- A session counts only while the way in which it began is on ([decision 0032](0032-the-way-through-the-service.md#the-session)).
- One from the sign-in service also follows that service: the app asks it again every 15 minutes while the session is used ([decision 0033](0033-sessions-follow-the-service.md)).
- The last use is written down every 10 minutes at most, not with each request.
- A session that began more than 5 minutes in the future does not count, because the clock was wrong then or is now. It is not removed.

**A sign-in while something changes.** Checking a password takes a moment. A session is added only if the account is still active and still has the hash that was checked, in one step that takes turns with disabling and with a new password. So none is left behind.

## Changing one's own password

Under "Your account", somebody who has a password changes it with the old one (#439, decided by the owner). `OwnPassword` in `packages/core` does it.

- **The old password is needed, with the same limits as a sign-in,** and the tries count together. So whoever only finds an open browser cannot keep its owner out. The new one is looked at first: one that is too short costs none of the tries.
- **One step:** the new hash, the end of all sessions, the entry in the audit trail, and a new session for the browser that asked. It happens only if the account is active and still has the hash that was checked. So of two changes at the same moment one counts, the other one is told that its old password is not right, and its session is over.
- **All other sessions end, also those from the sign-in service,** with the refresh tokens that the app had for them. That service and its own session are not touched, so its button goes on working. Whoever changes a password because of a stranger wants nobody left in the account.
- **The session of this browser begins with the password from then on,** also if it came from the service before. That is what was just given, as when an account is disconnected ([decision 0035](0035-connecting-accounts.md)). So the service is not asked about it any more.
- **If the answer gets lost on its way,** this browser is signed out as well. The new password works then.
- **It is never a way to a first password.** An account without one is refused (`no-password`), and everybody is while passwords are switched off (`passwords-off`). The page does not offer it then: `GET /api/session` says so in `canChangePassword`. An account from the sign-in service gets its first one [in another way](0035-connecting-accounts.md#a-first-password).

## There is always an admin

An admin cannot be disabled or lose the right while no other one is left who can really sign in: an active account that has a password while passwords are switched on, or an identity of the sign-in service that is set up. Admins can give up their own right, by the same rule. The same step looks once more whether whoever asks is an active admin at that moment. The first admin is added only while no active admin has a password, and while nobody new has become one through the service ([decision 0031](0031-who-gets-in-through-the-service.md)).

All these changes take turns: on SQLite one process writes at a time, and on Postgres they lock the table `account` against each other, though not against reading or signing in. So two admins who take the right from each other at the same moment cannot both succeed.

**What later issues have to keep to.**

- Whatever else takes the right from an admin, such as the group of a sign-in service ([decision 0031](0031-who-gets-in-through-the-service.md)) or deleting an account (#78), goes through the same lock and says what happens to the last one.
- An `identity` of a service that is no longer set up does not count as a way to sign in.
- `account.status` is a word, not yes or no, so more can be added (an account that is only invited). Only `active` can sign in.

**Alternatives considered.**

- **Limits in the database.** They would survive a restart, but a stranger could then make the app write with each try.
- **Locking an account after too many tries.** Anybody who knows an address could keep its owner out.
- **Signed tokens instead of rows** (such as JWT). They cannot be ended before their time without a list of those that are over, which is a table again.
- **bcrypt or scrypt.** Both are still fine. The design asks for argon2id, which needs more memory for each guess in a way that is easier to set.
