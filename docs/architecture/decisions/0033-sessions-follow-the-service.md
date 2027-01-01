# 0033. Sessions follow the sign-in service

**Status:** accepted, 1 Jan 2027 (#532). The owner approved the plan, with its times.

**The problem.** The app asked the service only when somebody signed in. Whoever was taken out of a group kept their session, and an admin kept the right, for up to 30 days.

**Decision.** The app asks the service for a **refresh token** at the sign-in. With it, `ServiceSessions` in `packages/core/src/auth/external` asks the service again while the session is in use. The answer goes through the same rules as a sign-in ([decision 0031](0031-who-gets-in-through-the-service.md)).

| When                                                                  | What happens                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The last answer is 15 minutes old (`OIDC_ASK_AGAIN_MINUTES`, 1 to 30) | The next request asks the service. Groups and the admin right follow the answer                              |
| The person is in no group any more                                    | All their sessions from the service and with a password end, as at a sign-in                                 |
| The service says no, or answers about somebody else                   | This session ends, always. The person signs in again                                                         |
| The service does not answer, or not in a way that can be used         | The session goes on for 1 hour at most after the last answer. Then nobody gets in with it until there is one |
| The service gave no refresh token                                     | The session ends 8 hours after it began. The log says what to switch on (`SIGNIN-14`)                        |

Sessions with a password are not touched, also when the account is connected with the service ([decision 0035](0035-connecting-accounts.md)), and neither are jobs: a job belongs to the account and not to a session.

## Who asks, and when

- **Only a session that is used is asked about,** and only by somebody who is signed in with it. So a stranger cannot make the app ask.
- **One question at a time for each session,** also with two processes. The question is written into the row of the session before the service is asked (`asked_at`), and only if the row is still as it was read. Of two that begin at once, one succeeds.
- **After a question without an answer, the next one comes 20 seconds later,** however often the session is used.
- **A request waits for 3 seconds at most,** and only the first one. It then goes on with the old answer, and the new one counts as soon as it comes. Only when the last answer is more than an hour old does a request wait for as long as the question takes, which is 10 seconds at most.
- **Groups and rights only.** A new address is taken over at the next sign-in, as before. Nobody gets an account by it, and a refusal counts as no failed sign-in.
- **An older answer can take a right, but not give one.** Two browsers of one person are asked about separately. If the answers cross, the app cannot tell which one is newer.
- **There are no connections that stay open.** If the app gets some one day (such as for live progress), each has to ask `Sessions.find` again and again, or it would outlive the session.

## The refresh token

- **It is sealed like the password of a mailbox** ([decision 0005](0005-credentials-only-encryption.md)), for one session of one account. So whoever can write into the database, but does not have `SECRET_KEY`, cannot put somebody else's into their own session. Which service gave it and for whom is sealed with it, so it never goes to another service.
- **It is a column of `session`, so it is gone when the session is:** after signing out, when the account is disabled or deleted, when the service in the settings changes, and when the session is over.
- **It is in no log, no error and no answer.** The app logs one of a few words.
- **Without the right `SECRET_KEY` it does not open.** The session goes on until the next question, and then the person signs in again (`KEY-01`). Nothing else is lost.

**When the service replaces it,** the new one is stored in the same step as the answer. If the answer is lost, because the app ends before that step or the answer comes too late, the new one is lost with it. The next question can then be refused although nothing is wrong with the person. **The session ends all the same.** The app cannot tell this from somebody who was switched off, and signing in again once is a small price.

**What is a no:** the service does not take the refresh token any more, it wants the person to come themselves, or it does not let them in. **What is none:** no answer, an answer with a status of 500 or more, whatever is in it, and a no to the app and not to the person, such as a wrong secret or a grant type that is not allowed. Then it counts as a service that does not answer.

## Signing out

**It works always, and asks nobody.** The app looks at the session as it is (`Sessions.look`), and ends it with its refresh token, also when nobody gets in with it at that moment because the service is away. Otherwise the session would be back with the service, for whoever sits at that computer then. In the access check this is a case of its own, `own-session`: it still needs the token of the page, and the route does not get to know whose session it is. Only a browser without any session gets a 401, so the page says that it worked only when it did.

When the session here is over, the app asks the service where a browser signs out there, and waits 3 seconds at most ([decision 0034](0034-signing-out-at-the-service.md)).

## The clock

The age of an answer is measured by the time since the app started, and not only by the clock. That begins when the app stores the answer, and for the sign-in itself with the first page after it. So nobody stays in longer because somebody set the clock back. After a start there is only the clock. If the last answer is then from a time that has not come yet, the app needs a new one before anybody gets in with the session. A clock that is set forward makes the app ask early, and nobody is signed out for it.

## Asking for the token

- **The app adds `offline_access` to what it asks for,** unless the service announces its scopes and that one is not there. An operator who knows better can name it in `OIDC_SCOPES`.
- **A service can refuse the whole login for it,** when the browser comes back or only when the app brings the code. Each one calls that something else: Keycloak says `not_allowed`. So after every refusal of a login that asked by itself, the browser goes there once more, without it. The person does nothing. That happens once at most, because the second login does not ask. There are two exceptions: a person who has said no there, and a wrong secret.
- **What the service said the first time is in the log,** because it can be about something else.
- **The start does not ask the service.** It warns when the last person who signed in came without a refresh token. The check of the settings asks the service, and says so when the scope is not announced.

**Limits that we know of**

- **Up to 15 minutes, and only when the session is used.** To keep somebody out at once, disable the account in the app.
- **The app knows what the service says to a refresh token.** A rule in the service that only counts at a sign-in does not reach an open session. So the two groups should be set in Unlisted too.
- **A service that repeats old groups cannot be noticed.**
- **Whoever signs in can take `offline_access` out of the address** in their own browser. They then have a session of 8 hours that follows nothing.
- **Somebody who finds the page to sign in, because the service was away for more than an hour,** has no button to sign out there. The session is back with the service, unless they sign in again or it is over by itself.
- **Signing out does not tell the service** that the refresh token is not needed any more. The app deletes its copy, and the service keeps its own until it is over.
- **Sessions from before this change have no token,** so they end 8 hours after they began.
- It was tried with `FakeOidcService` only. What Authentik does is from its source ([research](../../research/sign-in-services.md#authentik)).

**Not chosen**

- **The service tells the app (back-channel logout).** The app would need an address that the service can reach, and not every service does it. The owner left it out.
- **Asking on a timer for every session.** It would ask about people who are not there. The price: an admin who has lost the right and does not open the app still gets messages for admins through a channel of their own.
- **Keeping the access token.** The app does not need it again, so it is not stored.
- **Ending every session when the service is gone.** A restart of the service would sign everybody out.
