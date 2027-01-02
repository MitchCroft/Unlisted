# 0032. The way to the sign-in service and back

**Status:** accepted, 1 Jan 2027 (#164). The owner decided what can be set and who becomes the first admin (#15). This page says how somebody gets from the button to a session, and what the answers leave out.

**The problem.** [Decision 0030](0030-signing-in-with-a-service.md) proves who somebody is, and [decision 0031](0031-who-gets-in-through-the-service.md) says which account they get. Between the two is the browser. It leaves the app, and comes back with a `GET` that another website has made. Nothing that it brings can be trusted, and whoever asks for the address can be anybody.

**Decision.** There are two addresses, and `ServiceSignIn` in `packages/core` is behind both.

1. **`POST /api/oidc/login` begins a login.** The page sends it, so the check of the origin counts for it as for every other change. The answer is the address of the service, and the page goes there. It is no `GET`, so no link and no picture on another website can begin a login in somebody's browser.
2. **`GET /api/oidc/callback` ends it.** It gives the browser a new session, or one word about what was wrong, and sends it on.

## The login belongs to one browser

- **A cookie of its own, `unlisted-login`,** holds the secret text that `OidcSignIn` gives out. It is `HttpOnly` and `SameSite=Lax`, and is over after 15 minutes. With `https` its name begins with `__Host-`, like that of the session, so that no other website can write it. Without `https` nothing keeps others in the network from that.
- **So nobody can sign somebody else in to the wrong account.** Without the cookie, a link with the answer of somebody else's login would be enough, and the person would type their details into an account that is not theirs.
- **One login at a time in each browser.** A second one takes the place of the first, in every tab. The first one then says "begin again".
- **Every return uses the cookie up,** whether it worked or not. `HEAD` is not answered, because some programs try every link that way and would use the login up.

## The session

- **It is always a new one,** and the one that the browser had ends. It is not taken over, whoever it belonged to.
- **It begins in the same step that looks at the account.** The groups, the account and the session are read and written together. So nobody gets a session for an account that was disabled a moment before, and if the session cannot be stored, no account is made either.
- **Whoever may not use the app does not stay in it as somebody else.** After "You do not have access", the browser has no session any more. After any other refusal the one from before goes on.
- **It counts only while the service is the one in the settings,** and one that began with a password only while passwords are on. Otherwise somebody whom the service would refuse could stay for 30 days after the change. `session.method` says how it began, and `identity` at which service, so nothing more is stored. Each request looks at it, and each start deletes those that are over, so that they are not back when the setting is changed again. Nobody loses anything but the sign-in.
- **Connections and jobs.** Settings change only with a restart, which ends every connection. A job does not belong to a session. It goes on for the account that asked for it, and looks at that account's access before it begins, as after every restart.

## Where the browser goes

**Only to four places that are written in the code:** the first page, the check of the settings for somebody who has just become an admin, the page "Your account" for somebody who connects theirs or chooses a first password, and `/?service=` with one word. Or once more to the service in the settings, when that refuses to give a refresh token ([decision 0033](0033-sessions-follow-the-service.md#asking-for-the-token)). No part of the request says where to. The page to sign in stands in place of whatever was asked for ([decision 0021](0021-signing-in-over-http.md#what-the-pages-do)), and after the service that address is gone. So the page can keep it in the memory of the tab, and nobody else learns it.

**The words are fixed** (`SERVICE_OUTCOMES`), and the page has a sentence for each. What the service wrote into the address (`error_description`) is never shown, because anybody can write it. Anybody can also send a link with such a word. It only shows a sentence.

| Word                  | When                                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `again`               | The login took too long, was used, or did not begin in this browser                                                                |
| `denied`              | The service did not let the person through, or they said no                                                                        |
| `wait`                | Too many tries without an account                                                                                                  |
| `no-access`           | The groups, a disabled account, and everything else that only others can change                                                    |
| `no-account`          | They may come in, but get no account by themselves                                                                                 |
| `address-taken`       | An account has their address ([decision 0035](0035-connecting-accounts.md))                                                        |
| `disconnected`        | They have disconnected their account from the service ([decision 0035](0035-connecting-accounts.md))                               |
| `time-unknown`        | For a first password: the service does not say when they signed in ([decision 0035](0035-connecting-accounts.md#a-first-password)) |
| `not-anew`            | For a first password: the service let them through without a new sign-in                                                           |
| `another-person`      | For a first password: somebody else signed in there                                                                                |
| `not-anew-to-connect` | For connecting under "Your account": the service let them through without a new sign-in                                            |
| `not-possible`        | The service or a setting is at fault. The log says which                                                                           |

## What the pages do

- **Each word has a page of its own** in place of the page to sign in, with what to do next. "You do not have access" gives no reason and no code. The others have the code that is in the log, except for `not-possible`, which has `APP-01`.
- **The tab remembers where somebody wanted to go,** in its `sessionStorage`, while they are at the service. It is used once, when the first page is opened after that, and only if it is a page of the app. Whoever is signed in by then goes there, and so does whoever comes back with one of the words, because the next try begins at the same page. Whoever gives up at the service and opens the first page themselves stays there, and the tab forgets the other one.
- **The button asks the server first,** so a service that cannot be reached is said on the same page, and nobody lands on an error of the browser. It can be pressed again after 10 seconds: if somebody stops the browser on the way, or the service sends no page, nothing tells the page so.
- **Two words ask for the password of the account** (`address-taken` and `disconnected`), so that somebody can connect it ([decision 0035](0035-connecting-accounts.md)).
- **`GET /api/session` says how somebody signed in** (`signedInWith`), because the check of the settings looks different for somebody who entered no code.
- **The code from the log stays within reach** on the page to sign in while the server has one, so an admin can get back in when the service is away.
- **After signing out, the page says what is known about the service,** if there is one. Whoever came through it is sent there to sign out too ([decision 0034](0034-signing-out-at-the-service.md)).

## What strangers learn

- **Before the service has signed somebody in, nothing about any account.** Whether an address has an account (`address-taken`) is said only to somebody for whom the service vouches, and after 5 such answers in an hour they have to wait. That is counted for the person, not for the address on the network.
- **`/api/door` says that there is a service and what its button is called,** and not its address. Whoever presses the button learns that from the service itself.
- **What is wrong with the service is only in the log** and in the check for admins, each time with a code (`SIGNIN-07` to `SIGNIN-13`). Strangers get `APP-01`.
- **Each visitor can begin 30 logins in 15 minutes.** One that led to a session does not count. A family behind one address does not notice it, and nobody can make the app ask the service without end.

## The settings

- **`OIDC_AUTO_ACCOUNTS` does not keep out the first admin,** also when it is `false`. While there is no admin, somebody in `OIDC_ADMIN_GROUP` gets an account ([decision 0031](0031-who-gets-in-through-the-service.md#the-first-admin)). The start says so in the log until there is one.
- **They are read once, and a fault stops the start,** with the name of the setting (`START-33`, `START-34`). So nobody finds out at the first sign-in, and no fault can let somebody in who is not meant to come in.
- **A name that begins with `OIDC_` and is none of ours is a fault too.** With `OIDC_USERS_GROUP` in place of `OIDC_USER_GROUP`, there would be no group, and everybody could come in.
- **A setting without a value is a fault too,** also `PASSWORD_SIGN_IN`. Most other settings of the app count as not set then, because a compose file passes on a variable without a value so. Here that would take a group away without a word. `JOB_ISOLATION` is the same for the same reason.
- **So are quotes around a value, and a name that is nearly `PASSWORD_SIGN_IN`.** The first would be a part of the name of a group. With the second, passwords would stay on.
- **The start does not ask the service.** After a power cut both start at the same moment, and the service can need longer. `/admin/start-check` asks it, each time that somebody looks.
- **A private address counts only for the host in `OIDC_ISSUER`,** and only with `OIDC_ALLOW_PRIVATE_ADDRESS`. The service names the other addresses itself. If one of them is at another host in a private network, it is refused, because a service that somebody has taken over could send the app to any machine there.

**Limits that we know of**

- **Signing out at the service can end less than people think.** How it is set up decides whether the next press of the button asks for a password ([decision 0034](0034-signing-out-at-the-service.md)).
- **Whoever is taken out of a group keeps their open session** for 15 minutes at most while they use it, and longer only if the service cannot be asked ([decision 0033](0033-sessions-follow-the-service.md)).
- **The check of the settings cannot tell whether the client id and the secret are right,** because the service looks at them only when somebody signs in.

**Not chosen**

- **The service's answer as a form (`form_post`).** The cookie would need `SameSite=None`, and then it goes along with requests from every website.
- **An address to go back to, in the address or the cookie.** It is a way to lead somebody to another website if the check of it ever has a hole.
- **A redirect as the answer to the button, in place of an address in JSON.** The content security policy lets a form go only to the app itself, and a script cannot see where a redirect leads.
