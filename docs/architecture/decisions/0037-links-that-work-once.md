# 0037. Links that work once

**Status:** accepted, 2 Jan 2027 (#78). The owner said yes to the [plan for accounts](https://github.com/MitchCroft/Unlisted/issues/78#issuecomment-8281769859), and its second section is what this page keeps. What goes further than the plan is marked with "Further than the plan". [Invitations](#invitations) and [new passwords](#new-passwords) use one. The other pages come one after the other.

**The problem.** Accounts need links: an invitation, a new password, a first password, a move to another sign-in service, and the confirmation of an address. Whoever has such a link gets into an account with everything in it, or makes one. If each part of the app stored and ended its links itself, one of them would forget a case.

**Decision.** One service, `Links` in `packages/core/src/auth/links`, and one table, `account_link`, for all of them. What a link can be for stands in one list, `LINK_RULES`, with how long it lasts, whom it is for and who can make it. The tests run over that list, so a new purpose has them at once.

## What is stored

- **The token is 32 random bytes, and the database has only its SHA-256.** Nobody gets in with a copy of the database. `make` gives the link out once, inside a `Secret`, which prints as `[secret]`. It is in no table, log, audit entry or error, and a test looks for it in the bytes of the files.
- **The link is `BASE_URL/link#<token>`,** built only from `BASE_URL`. What stands after `#` is not sent to a server.
- **A word for the purpose that the app does not know is refused,** and so is a link with something missing, such as an account where there has to be one. That happens with a damaged database, or with one that a newer version has used. Such a link does not work, the log says it once an hour with the place, and the list for admins shows it as damaged, so that they can withdraw it. It hides no other link and keeps none from being made. The database has no list of the words, as for actions in the audit trail.

## Using one

- **Opening changes nothing** (`look`), because mail programs and virus checks open links by themselves. Only `use` uses it up.
- **Using it and what it does are one step.** `use` gets what has to change, and the database makes that change in the transaction that deletes the link. Of two at the same moment, also in two processes, one gets through. When the change cannot be made, everything is undone and the link still works, and `use` says why.
- **How a part of the app adds its change:** a member in `LinkChange`, its reasons in `LinkRefusal`, and how each database makes it in `LINK_CHANGES` (`packages/db/src/links/link-changes.ts`). Without the last one it does not compile. There are `add-account` and `set-password`. The tests of the links themselves have a change of their own, which is written like that.
- **A link is used only for its purpose, and only for its account.** With another purpose it gives the same answer as one that is over, and stays. Each change says itself which account it is about (`accountId`), and the entry in the audit trail takes it from there, so that the two cannot differ. A change for another account than that of the link is a mistake in the code, and fails.
- **Used, over, withdrawn and never there give one answer,** `link-over`.
- **It signs nobody in.** Only `Sessions` gives out sessions.

## When it ends

| How it ends                                                                  | Which links                                                                                                                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Its time is over                                                             | All. 7 days for an invitation, 1 hour for a new password that was asked for by email or made by the command, 24 hours for the rest |
| It was used, or an admin withdrew it                                         | That one                                                                                                                           |
| A newer one is made                                                          | Those with the same purpose for the same account, or for the same address if they are for none                                     |
| The account is disabled, becomes an admin, or gets a new password in any way | All for that account                                                                                                               |
| The address of the account changes                                           | All for that account. Further than the plan: it may have gone to the old mailbox                                                   |
| The account is connected with a sign-in service                              | The one for the move to another service. Further than the plan: its owner has done that already                                    |
| Whoever made it is disabled, or no admin any more                            | All that they made                                                                                                                 |
| Nobody signs in with a password                                              | All but the one for the move to another service                                                                                    |
| It began more than 5 minutes after now                                       | All. The clock was wrong then, or is now                                                                                           |

- **Two locks on the same door.** Each change of an account ends the links in its own step (`endLinks`), and `use` looks at all of it again. The first one is there so that a link does not come back: when an admin is enabled again, or gets the right back, the old links stay gone. Further than the plan, which only asks for the second.
- **No link lasts longer than its purpose says,** whatever is stored as its end.
- **Used ones are deleted at once.** Those that are over go 7 days later, at the start of the app or once a day, so that an admin sees that an invitation ran out. Those that need a password go with the same look while nobody signs in with one.
- **After an older copy of the database is brought back,** a used link could work again. So the steps for that have to delete all links (#26).

## Who can bring one about

- **Admins** make all but two kinds. That they still are one is looked at in the step that stores the link.
- **Somebody who only types an address** asks with `mayAsk` first, which looks nothing up: 3 links an hour for one address, 5 and then one every 3 minutes for one visitor, and 60 an hour together. Over the limit for an address, the answer is the same, and nothing goes out.
- **Wrong tokens** are taken 10 times from one visitor, and then once a minute. They give one line in the log an hour, without the token and without who it was. A link that works counts there too when its change is refused, such as an invitation for an address that has an account by now. Otherwise whoever has it could make the app work on a password again and again. That refusal has one line in the log an hour as well.
- **The limits are in memory,** like those for signing in. What an admin makes counts nowhere, so strangers cannot keep an admin from helping.

## Who vouches for an address

A password link by email lets in whoever reads that mailbox. So it goes only to an address that somebody vouches for. `account.address_known_by` says who that is: `link`, `admin`, `service`, `operator`, or `nobody`. A word that the app does not know counts as `nobody`.

- **New accounts:** `operator` for the first admin, `admin` for one that an admin adds, and for one from the sign-in service `service` if it vouches for the address, and otherwise `nobody`.
- **It never goes back to `nobody`.** The service can make it `service` later, when it vouches for the address that the account has.
- **Accounts from before this version:** `operator` with a password, `service` if the service vouched for exactly the address that the account has, and otherwise `nobody`. An account from the service whose owner chose a password later has a password too, and nobody has looked at its address. So it does not count as `operator`. The audit trail says which ones those are. If its entries are gone, nobody can tell any more, and only the service can vouch.
- **Without it,** an admin can still pass a link on by hand.

## On the page

- **The page takes the token out of the address bar before it asks or shows anything** (`LinkInAddress`), and keeps it only in its memory. So it is not in the address, not behind the button "back", and not in what the page stores. After a reload the page has no token any more, and asks to open the link again.
- **The token goes to the server only in the body of a request.** `POST /api/links/look` is for strangers, so it picks each field by its name, and says only what the page has to show. Tokens that do not work count against the limit.
- **One answer and one page, with the code SIGNIN-18,** for a link that was used, ran out, was withdrawn or never was there. Somebody with the link learns no more.
- **Whoever is signed in already** sees who that is, and can go back without using the link up. If they go on with an invitation, the browser is signed in with the new account, and their session ends, as with every other sign-in. With a new password for another account, they stay signed in with their own.

## Invitations

- **An invitation makes an account without the admin right, and changes none that is there.** The change has no field for the right.
- **An address counts as taken** if any account has it, however that one signs in, or signs in with it. Further than the plan: the second part, because an account can have another address from the service than the one it signs in with. This is looked at when the link is made and once more in the step that adds the account. If an account got the address in between, nothing is changed, and the link is still there.
- **With passwords off** the server makes none and refuses open ones, before it looks at the token.
- **An admin can withdraw every link in the list,** also one that cannot be read, because nobody knows what such a link was for.
- **Nobody is signed in by the server.** The page signs in with the words that were just typed, so the limits and the entries are those of every sign-in.

## New passwords

- **The link replaces a password, and never adds the first one.** An account that signs in only with the service gets none (`no-password`), and so does one that is switched off. Only an admin reads these reasons. Whoever has a link reads that it does not work, also when the password went away while the link was open.
- **One step in both databases:** the link is used up, the new password counts, and all sessions and all other links of the account end, or nothing happens. It is the same step as for every other new password (`setPassword` beside each repository). On Postgres it holds the account first, so that a sign-in with the old password that is going on leaves no session. Of a link and its owner who changes the password at the same moment, one gets through.
- **Nothing else of the account changes,** and nobody is signed in, also not by the page: it says that the password is saved and leads to the page to sign in. So somebody who is signed in with another account in that browser stays signed in there.
- **It is for other admins too,** as the owner decided. The link ends when its account gets the admin right, so an old one never becomes worth more.
- **Nobody makes one for their own account** (`own-account`). Further than the plan: a password of one's own is changed with the old one, so that a browser that somebody has left open is not enough to keep them out of their account ([#439](https://github.com/MitchCroft/Unlisted/issues/439)). Another admin can make one, or the one-time code.
- **The list of accounts says that a link is open and until when,** never the link itself. There is never more than one for an account.
- **Invitations and new passwords share their code:** `showLink` says what the page of a link may say, and the card with the link and the page to choose a password are the same.

## In the audit trail

`link-made`, `link-withdrawn` and `link-used` have the random id of the link and its purpose. Whoever made or withdrew it is the account of the entry. For a link that is for an account, the first two are called `link-made-for-account` and `link-withdrawn-from-account`, and name it, because every action has a fixed list of details and an invitation has no account. So whoever has the account sees on "Your sign-ins" that an admin made a link for it. An entry never has the token, its hash or an address.

## What it does not do

- **Whoever gets hold of a link for a password gets into the account.** They cannot do it unnoticed: the password of the owner stops working, and all sessions end. That can be the admin who made the link, and nothing can prevent it ([trust model](../../design.md#trust-model)).
- **An invitation that was made twice for two spellings of an address is one,** but an address that the mail server treats as the same, such as with a dot more, is another one.
- **Somebody who knows an address can end the link that an admin has just passed on,** by asking for one by email, because the newer one counts. That can happen only once asking by email exists, and 3 times an hour at most. What should happen then is open ([#379](https://github.com/MitchCroft/Unlisted/issues/379)).
- **The list of visited pages that a browser keeps has the whole link, until somebody clears it.** The browser writes the address down before any page can do something about it, and no page can take it out again. Chromium 159 was tried (2 January 2027). After the link is used, that entry is worth nothing. Until then, whoever uses the same browser could find it.
- **Two processes count the limits by themselves,** and a restart clears them.
