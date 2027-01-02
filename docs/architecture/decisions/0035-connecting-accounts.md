# 0035. Connecting an account with the sign-in service, and disconnecting it

**Status:** accepted, 1 Jan 2027 (#449). The owner decided how an account is connected: with its password, once. Since the same day it also says how an account from the service gets [a first password](#a-first-password) (#542, decided by the owner). This page says how that is kept safe, and what it leaves out.

**The problem.** Somebody has an account with a password, and then the operator adds a sign-in service. The service says an address, and [decision 0031](0031-who-gets-in-through-the-service.md) lets nobody into an account because of an address. So whoever had an account before could not use the service, and could not get in at all once passwords are switched off.

**Decision.** Two things have to come together: the service proves who somebody is there, and the password of the account proves that it is theirs. `ServiceConnections` in `packages/core/src/auth/external` takes both. There are two ways to it, and both end in the same step:

1. **After signing in at the service.** The address has an account, so the page asks for its password once. Then the account is connected, and they are signed in.
2. **From "Your account".** Somebody who is signed in goes to the service, comes back, sees who they are there, and enters their password.

## What a connection is

- **One person of the service for one account, and one account for one person.** The database keeps both, with a unique index for each, so it also holds for two at the same moment.
- **An account that has somebody from this service already takes nobody else,** also not with the password. Somebody has to disconnect the first one before.
- **A person who has another account here keeps that one.** Nothing is moved from one account to the other. They read which of the two it is, and can disconnect the first if it has a password. If the service made it, it has none, and they choose [a first one](#a-first-password) before. Then they can disconnect it and connect the other one. That happens to whoever has another address at the service and presses its button before they have connected their account. So the guide says to connect first in that case.
- **Doing it twice is like doing it once.**
- **The account stays as it is:** its people, mailboxes, requests, shares, its address and its password. A test compares every table before and after.

## Who is connected never comes from the page

- **The server remembers whom the service has just proven,** in memory, for 15 minutes. The browser has only a random key to it, in a cookie of its own (`unlisted-waiting`, `HttpOnly`, as that for the login). After a restart, they sign in there again.
- **Signing out ends it:** the cookie goes, and the server forgets what it has, so a copy of the cookie is no use either. What somebody began under "Your account" belongs to their session as well. So it is also over when that session ends in another way, such as with a new password, or when somebody else signs in.
- **What a login is for is on the server too,** by the key of that login. So a login that began under "Your account" can connect only that account, and can sign nobody in.
- **For a login from "Your account", the app asks the service to have somebody sign in anew** (`prompt=login`, and with `max_age` one that is a minute old at most). Otherwise it would be whoever used the service last in this browser. The page shows who it is before it asks for the password.
- **A sign-in that is known to be too old connects nobody.** The rule is that of [a first password](#a-first-password), in the same code: after they pressed the button, and less than 5 minutes ago when they come back. Nothing waits then, nobody is signed in or out, and the page says what to do. It differs in one thing: **a service that does not say the time is no reason to refuse** (decided by the owner on 2 January 2027, [#567](https://github.com/MitchCroft/Unlisted/issues/567)). Otherwise nobody with such a service could connect an account, and the password of the account is asked for in any case. A time that is there and cannot be, such as one that has not come yet or a word, is refused, and does not count as none.

## The password

- **It is always asked for,** also from somebody who is signed in, and also for disconnecting. A browser that was left open is not enough to get into an account for good, or to keep its owner out.
- **It is the same check as for signing in** (`PasswordCheck`), with the same limits. Tries at both places count together.
- **It works for connecting while `PASSWORD_SIGN_IN` is `false`.** It signs nobody in by itself then: the service has to have proven somebody first. So an app can go over to the service without locking anybody out.
- **Every failure looks the same:** a wrong password, an account without one, one that is disabled, and one that is gone. The page is also the same whatever account has the address. It may be that of somebody else.

## The session, and the refresh token

Sessions follow the service by how they began ([decision 0033](0033-sessions-follow-the-service.md)), and not by whether the account is connected.

- **After the first way, the session began at the service.** So it gets the refresh token of that login. Until the password is there, the token is only in memory, with the person who waits. It goes with them: when the account is connected, after 15 minutes, or with the app.
- **The answer of the service counts from when it was given,** and not from when the password came. So a change of the groups takes no longer to arrive here than with any other session. The 8 hours of a session without a refresh token count from there too.
- **What signing out at the service needs waits in the same way** ([decision 0034](0034-signing-out-at-the-service.md)). After the second way and after disconnecting, the session began with the password, so signing out of it does not lead to the service. The page says that they may still be signed in there.
- **If the account was connected in the meantime,** the answer that waited can take the admin right and not give it, as with any older answer.
- **From "Your account", the login asks for no refresh token.** No session begins with it. The one that is there began with the password, and goes on without a question to the service.
- **After disconnecting,** the sessions from the service are gone with their tokens, also if the service is being asked at that moment.

## Who is an admin

From the first sign-in through the service on, the group decides who is an admin ([decision 0031](0031-who-gets-in-through-the-service.md)). So connecting would take the right from an admin who is in no such group. The server refuses that once, the page says what would happen, and only a second press does it. The last admin who can sign in keeps the right, as with every sign-in.

## Disconnecting

- **Only if there is another way to sign in:** the account has a password, and passwords are on. Otherwise the server refuses it, whatever the page shows.
- **The sessions that began at the service end at that moment.** The browser that asked goes on, with a new session that began with the password.
- **The app remembers who was disconnected** (`disconnected_identity`: issuer, subject and account, and no address). Otherwise the next sign-in there would do one of two wrong things: with the same address, nothing would have changed for them, and with another one they would get a second, empty account. So they read that their account is not connected any more, and the password connects it again. The entry goes with the account, and when the person is connected again.
- **The role stays.** Whoever became an admin by the group is still one after that, until an admin of the app changes it.

## A first password

An account that the service made has no password. So it could never be disconnected, and would be lost without the service. Under "Your account", its owner can choose one. `FirstPassword` in `packages/core/src/auth/external` does it.

**There is no old password to ask for, and an open browser must never be enough.** So they sign in at the service once more, and the app believes only what the service has signed:

- **The app asks for a new sign-in, and then looks whether it was one.** Both `prompt=login` and `max_age` are requests, and services differ in what they do with them ([what was found out](../../research/sign-in-services.md#is-a-sign-in-a-new-one)). What counts is `auth_time` in the signed proof of this one login. Without it nobody gets a password, and the page says why.
- **The sign-in has to be after they pressed the button,** and less than 5 minutes ago until the password is there. Whoever finds an open browser can use a sign-in from before the button, however short ago that was. So its age alone would not be enough.
- **Both times are of the service:** the app takes how far `auth_time` is before `iat`, and compares that with how long the login took here. So it does not matter whether the two clocks are the same. 5 seconds are allowed for the rounding.
- **It has to be the person of this account.** Somebody else who signs in there gets nothing, and no account either.
- **It is a sign-in like any other,** so the groups count: whoever may not use the app any more is signed out, and whoever is no admin any more loses that right first.
- **What it allows is for this account, this session, this one thing and one time.** Whoever signs out has ended it, [as for connecting](#who-is-connected-never-comes-from-the-page). It is only in memory, with the key in the cookie `unlisted-waiting`. It is kept apart from those who wait to be connected, so neither can be used for the other.

**Then it is one step,** as when somebody changes their password ([decision 0017](0017-passwords-and-sessions.md#changing-ones-own-password)): the password, the end of all sessions, the entry in the audit trail, and a new session for this browser, which began with the password. The step looks at everything again. Nothing happens if the account has got a password in the meantime, was disabled, or is not connected with this person any more. It never replaces a password.

- **People sign in with the address of their account.** If another account signs in with it already, nobody gets a password, and the log says so.
- **It is offered only while people can sign in with a password,** and the server refuses it otherwise.
- **If the answer gets lost on its way,** this browser is signed out. The new password works then, and so does the service.

## When the service is another one

The issuer is a part of who somebody is. So after a move, or when the address of the same service changes, nobody is known. **The app connects nobody by itself then.** Somebody at the new service can have the address of somebody else at the old one. Each start says how many accounts that concerns (`START-37`), and so does the page "Signing in". Whoever has a password connects their account as above. For accounts without one, nothing is decided yet (#543). While the old service still works, its people can choose [a first password](#a-first-password), and then they can connect their account as well.

## Tries

Whoever comes back from the service and has no account is told so 5 times in an hour at most ([decision 0032](0032-the-way-through-the-service.md#what-strangers-learn)). Connecting gives these tries back, because from then on nothing is said about an address any more.

## What is noted

The audit trail has `service-connected`, `service-disconnected` and `first-password-chosen`, with the account and nothing from the service. If a connection is refused because of another person, another account or an old sign-in, the log has `SIGNIN-16`, once an hour at most. If somebody cannot choose a first password, it has `SIGNIN-17` in the same way. Nothing that was typed and no address is in either.

**Limits that we know of**

- **For connecting, a service that does not say when somebody signed in can ignore `prompt=login`,** and the app cannot tell. It goes on then. The page shows the name and the address there, and the password is asked for after that.
- **What counts as signing in is up to the service.** The app sees when it was, and not how: with a password, a passkey or a second factor.
- **For 5 minutes at most, the browser is enough** after somebody has signed in there for it, and has neither chosen a password nor signed out.
- **After choosing one, the session began with the password,** so the groups at the service reach it only with the next sign-in there.
- **Somebody who is taken out of a group can still sign in with their password** while passwords are on, and a session that began with it does not end. Only the service looks at the groups. The guide and the page "Signing in" say so.

**Not chosen**

- **A first password with a link by mail.** The service may have another address for somebody than they read, and the app has no mail server of its own yet.
- **An old sign-in for a service that does not give its time.** Then whoever finds an open browser could get in for good. An admin can help such a person with a link once there is one (#540).
- **A matching address is enough, if it is confirmed on both sides.** The owner wants this as a setting, off at first. The app does not know yet whether the address of an account with a password is confirmed (#455), so it cannot be safe now. Authentik says of no address that it is confirmed unless somebody changes that, so the setting would also do nothing there.
- **Somebody who is signed in connects without the password.** It would save one step, once. Whoever finds an open browser could then stay in the account for good.
- **Moving everything into the other account** when somebody has two. Nothing tells the app which mailbox and which requests should win.
