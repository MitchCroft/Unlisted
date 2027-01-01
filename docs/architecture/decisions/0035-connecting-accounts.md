# 0035. Connecting an account with the sign-in service, and disconnecting it

**Status:** accepted, 1 Jan 2027 (#449). The owner decided how an account is connected: with its password, once. This page says how that is kept safe, and what it leaves out.

**The problem.** Somebody has an account with a password, and then the operator adds a sign-in service. The service says an address, and [decision 0031](0031-who-gets-in-through-the-service.md) lets nobody into an account because of an address. So whoever had an account before could not use the service, and could not get in at all once passwords are switched off.

**Decision.** Two things have to come together: the service proves who somebody is there, and the password of the account proves that it is theirs. `ServiceConnections` in `packages/core/src/auth/external` takes both. There are two ways to it, and both end in the same step:

1. **After signing in at the service.** The address has an account, so the page asks for its password once. Then the account is connected, and they are signed in.
2. **From "Your account".** Somebody who is signed in goes to the service, comes back, sees who they are there, and enters their password.

## What a connection is

- **One person of the service for one account, and one account for one person.** The database keeps both, with a unique index for each, so it also holds for two at the same moment.
- **An account that has somebody from this service already takes nobody else,** also not with the password. Somebody has to disconnect the first one before.
- **A person who has another account here keeps that one.** Nothing is moved from one account to the other. They read which of the two it is, and can disconnect the first if it has a password. If the service made it, it has none, so nothing gets them out of it until #540 or #542. That happens to whoever has another address at the service and presses its button before they have connected their account. So the guide says to connect first in that case.
- **Doing it twice is like doing it once.**
- **The account stays as it is:** its people, mailboxes, requests, shares, its address and its password. A test compares every table before and after.

## Who is connected never comes from the page

- **The server remembers whom the service has just proven,** in memory, for 15 minutes. The browser has only a random key to it, in a cookie of its own (`unlisted-waiting`, `HttpOnly`, as that for the login). After a restart, they sign in there again.
- **What a login is for is on the server too,** by the key of that login. So a login that began under "Your account" can connect only that account, and can sign nobody in.
- **For a login from "Your account", the app asks the service to have somebody sign in anew** (`prompt=login`). Otherwise it would be whoever used the service last in this browser. The page shows who it is before it asks for the password.

## The password

- **It is always asked for,** also from somebody who is signed in, and also for disconnecting. A browser that was left open is not enough to get into an account for good, or to keep its owner out.
- **It is the same check as for signing in** (`PasswordCheck`), with the same limits. Tries at both places count together.
- **It works for connecting while `PASSWORD_SIGN_IN` is `false`.** It signs nobody in by itself then: the service has to have proven somebody first. So an app can go over to the service without locking anybody out.
- **Every failure looks the same:** a wrong password, an account without one, one that is disabled, and one that is gone. The page is also the same whatever account has the address. It may be that of somebody else.

## The session, and the refresh token

Sessions follow the service by how they began ([decision 0033](0033-sessions-follow-the-service.md)), and not by whether the account is connected.

- **After the first way, the session began at the service.** So it gets the refresh token of that login. Until the password is there, the token is only in memory, with the person who waits. It goes with them: when the account is connected, after 15 minutes, or with the app.
- **The answer of the service counts from when it was given,** and not from when the password came. So a change of the groups takes no longer to arrive here than with any other session. The 8 hours of a session without a refresh token count from there too.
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

## When the service is another one

The issuer is a part of who somebody is. So after a move, or when the address of the same service changes, nobody is known. **The app connects nobody by itself then.** Somebody at the new service can have the address of somebody else at the old one. Each start says how many accounts that concerns (`START-37`), and so does the page "Signing in". Whoever has a password connects their account as above. For accounts without one, nothing is decided yet.

## Tries

Whoever comes back from the service and has no account is told so 5 times in an hour at most ([decision 0032](0032-the-way-through-the-service.md#what-strangers-learn)). Connecting gives these tries back, because from then on nothing is said about an address any more.

## What is noted

The audit trail has `service-connected` and `service-disconnected`, with the account and nothing from the service. If a connection is refused because of another person or another account, the log has `SIGNIN-16`, once an hour at most. Nothing that was typed and no address is in either.

**Limits that we know of**

- **`prompt=login` is a request.** A service can ignore it, and the app does not check that. The page shows the name and the address there, and the password is asked for after that.
- **Somebody who is taken out of a group can still sign in with their password** while passwords are on, and a session that began with it does not end. Only the service looks at the groups. The guide and the page "Signing in" say so.

**Not chosen**

- **A matching address is enough, if it is confirmed on both sides.** The owner wants this as a setting, off at first. The app does not know yet whether the address of an account with a password is confirmed (#455), so it cannot be safe now. Authentik says of no address that it is confirmed unless somebody changes that, so the setting would also do nothing there.
- **Somebody who is signed in connects without the password.** It would save one step, once. Whoever finds an open browser could then stay in the account for good.
- **Moving everything into the other account** when somebody has two. Nothing tells the app which mailbox and which requests should win.
