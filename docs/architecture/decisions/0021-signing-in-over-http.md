# 0021. How somebody signs in over HTTP

**Status:** accepted, 31 Dec 2026 (#74). The owner decided the token and the check of the origin, and the setting for home networks without https. [Decision 0017](0017-passwords-and-sessions.md) has the passwords, the limits and what a session is.

**Decision.** The browser has the session in a cookie that no script can read. Each request that changes something has to come from a page of the app: its `Origin` is exactly `BASE_URL`, and it brings along a token that belongs to the session. One place checks both for every route, so no route can leave them out. The first admin is made with a code that only the operator can read.

## The cookies

|                 | With `https` in `BASE_URL`                        | With `http`                                                     |
| --------------- | ------------------------------------------------- | --------------------------------------------------------------- |
| Who is allowed  | everybody                                         | `localhost`, and other addresses only with `ALLOW_HTTP_SIGN_IN` |
| The session     | `__Host-unlisted-session`, `Secure`               | `unlisted-session`, not `Secure`, or browsers would drop it     |
| A known browser | `__Host-unlisted-browser`, `Secure`               | `unlisted-browser`, not `Secure`                                |
| For both        | `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain` | the same                                                        |

- **Only `BASE_URL` decides.** What a proxy or a visitor says about the protocol or the host changes nothing.
- **`__Host-`** makes browsers refuse such a cookie from anybody but the app itself, over https. Without it, a website at a name next to the app's could put its own session into somebody's browser.
- **With two cookies of the same name, none counts,** because nobody can tell which one the app has given out.
- **A sign-in always makes a new session,** and ends the one that the browser had. The app never takes over a value that came with the request. So nobody can prepare a session for somebody else.
- **`ALLOW_HTTP_SIGN_IN`** is for a home network where the operator trusts everybody. Its price is in the troubleshooting page (`START-26`), and each start says in the log that it is on, whatever `LOG_LEVEL` says. There is no way to switch on http without it.

## Requests that another website makes

**The origin.** Browsers write `Origin` themselves, and no page can change it. It is compared as a whole, for every method but `GET`, `HEAD` and `OPTIONS`. A request without it is refused, also one from a program that is no browser: such a program has to send the header. This also covers signing in and making the first admin, where there is no session yet. Without that, another website could sign somebody in as somebody else.

**The token of the page.** It is worked out from the token of the session, and stands in the header `x-csrf-token` of the two answers that say who is signed in. The page sends it back in the same header. Another website can neither read that answer nor send that header without being allowed to, which the app allows nobody. It is a second lock: if one of the two has a hole one day, the other one holds.

- Both are in the access check that every route goes through, before a body is read. A route cannot switch them off. A test goes through the list of all routes of the running server.
- Signing in takes only JSON. A form of another website cannot send that.
- A page that was open while somebody signed in again in another tab has an old token. The answer says so, with the reason `page-out-of-date`. The page can then ask who is signed in, which brings the right token, and go on, but only if it is still the same person. The answer itself does not have the token, and only a page at `BASE_URL` gets to see this reason.
- If somebody opens the app at another address than `BASE_URL`, nothing that changes something works there. The answer and the log say so with `ADDRESS-01`.

## The code for the first admin

- **There is one only while no active admin has a password** and people sign in with passwords. That includes an app whose admins all come from a sign-in service: when that breaks, this is the way back in, and it takes a restart. A code ends when somebody becomes an admin through the service who was not one when it was made ([decision 0031](0031-who-gets-in-through-the-service.md)).
- **The app makes 32 random bytes at each start,** or takes `SETUP_TOKEN`, which needs 16 to 200 characters. It keeps only the hash, in memory. So a restart makes another code, and the one from before does not work any more.
- **It is shown once,** when the server listens, in a line of its own that `LOG_LEVEL` does not switch off. Nothing else writes a secret to the log. The one from `SETUP_TOKEN` is never shown.
- **It works once.** Of two people who use it at the same moment, the database lets one through. A mistake in the form does not use it up.
- **5 wrong codes for each visitor, then one more every 3 minutes.** These tries are counted apart from those for signing in. There is no limit for all visitors together: strangers could use that up, and keep the operator out. That is what happens if the app is behind a proxy that `TRUSTED_PROXIES` does not name: all visitors then count as one, for the code as for signing in (`PROXY-01`). A made code cannot be guessed all the same. One that somebody chose can be, if it is a word that others think of.
- **Whoever can read the log can make the first admin,** as long as there is none. After that, the code in the log is worth nothing.
- It makes the account and no session. The page then signs in like everybody, so there is one place that gives out sessions.

There is no way to set the email address and the password of an admin in the settings. The owner had asked for one and then left the choice open (#74, 30 December 2026). One way to start is easier to explain and to test, and a password in the settings stays in files, backups and the output of `docker inspect`.

## A known browser

Strangers at about a dozen places can use up all tries for one email address ([decision 0017](0017-passwords-and-sessions.md#limits-against-guessing)). So a browser in which somebody has signed in gets a mark, and has 5 tries of its own for that address, wherever it is.

- **The mark is no way in.** Whoever has it still needs the password. It stays after signing out, for 90 days.
- **It needs no table.** It is a random number, the time, and a signature over both and the email address, with a key that is made from `SECRET_KEY` for this alone. So it still counts after a restart, and nobody can make one or change one. The address is not in it.
- **It counts for one address.** With another one, or when it is too old, the answer is the same as without it.
- **Its price:** whoever copies it gets 5 more tries at that password, and one more every 3 minutes. The limit for all tries of one visitor counts as well.

## What every answer has

A content security policy that allows only what the app itself serves, and no script or style inside a page. No other website can put the app into a frame. No other website can load an answer into a page of its own, or hold on to a window of the app (`Cross-Origin-*-Policy: same-origin`). All of it stands in one file, `apps/server/src/http/security-headers.ts`.

- **`Cache-Control: no-store`,** because answers are about people. Only the files of the web app say otherwise, because they are the same for everybody.
- **`Referrer-Policy: same-origin`,** so that companies do not learn where the app is. With `no-referrer`, browsers would leave out the origin of a form, and the check above would refuse it.
- **No `Strict-Transport-Security`, also not with `https`.** The owner decided on 31 December 2026 (#77) that this is left to the reverse proxy. [The design](../../design.md#network-and-reverse-proxy) says why, and what to know before setting it there.

## What the pages do

- **They have no address of their own.** The page to sign in stands in place of whatever was asked for, and signing in leads there because the address never changed. So no part of an address says where to go next, and no link can lead anybody to another website.
- **An app with an `https` address takes no password on a page that was opened over `http`.** The server would refuse it, but only after others in the network could have read it. `/api/door` says whether that is so (`needsHttps`), and not what the address is, because strangers can ask that too. Whoever can change what goes over the network can change the page as well: only `https` from the start protects against them.
- **What is typed is only in the memory of the page.** It never gets into an address, the storage of the browser or the log. The code is typed, and a link cannot fill it in.
- **Signing out takes everything off the page, in every tab of the browser, without asking the server again.** The tabs tell each other two words, "signed-in" and "signed-out", and never who it is. After "signed-in" each tab asks the server. If signing out does not work, the page says so and stays, because no script can take the session away. It works also while nobody gets in with the session ([decision 0033](0033-sessions-follow-the-service.md#signing-out)). The choice of light or dark stays. After that, whoever came through a sign-in service goes there to sign out too ([decision 0034](0034-signing-out-at-the-service.md)).
- **The server looks at the code together with the account.** So a wrong code shows after the second step, and leads back to the first one with everything still there. An answer about the code alone would be one more thing that strangers can ask.
- **The pretend server is in no build for users,** and its page tells the tabs of the real app nothing.

**What later issues have to keep to.**

- Every new address of the server begins with `/api/`, so that it is never taken for a page.
- A route that changes something is never a `GET`.
- The return address of a sign-in service is a `GET` from another website. It has a check of its own, with `state` and a cookie, and starts its session through the same `Sessions` and `SignInCookies` ([decision 0032](0032-the-way-through-the-service.md)).
- Whoever serves the pages (#457 and later) keeps to the policy: pictures come from files, and not from `data:` addresses inside a page.

**Alternatives considered.**

- **A token in a second cookie that the page reads and sends back.** It needs a cookie that scripts can read, and somebody who can write cookies for the app's name can get around it.
- **Only `SameSite=Lax`.** Other websites at a name next to the app's count as the same site, and so do other programs on `localhost`.
- **`Sec-Fetch-Site` instead of `Origin`.** Browsers send it only over https and to `localhost`, so it would be missing in a home network.
- **A session as soon as the first admin is made.** One request less, but a second place that gives out sessions.
- **Not starting at all with `http`.** That was the first plan. The owner chose the setting instead, for people who run the app at home and have no certificate.
