# 0034. Signing out at the sign-in service too

**Status:** accepted, 1 Jan 2027 (#531). The owner decided that signing out of Unlisted also signs out at the service. This page says how, and what the app can know about it.

**The problem.** The session here ended, and the one at the service went on. On a computer that several people use, the next one pressed the button and came in as the person before.

**Decision.** Whoever came in through the service is sent to its address for signing out, after the session here is over. The service sends the browser back to `/signed-out`, and the page says what is known.

1. `DELETE /api/session` ends the session. That is the first thing, and nothing that the service does can stop it.
2. Only then the server makes the address, with the one that the service names in its description (`end_session_endpoint`). It waits at most 3 seconds.
3. The page clears itself and tells the other tabs, as before. Then it goes to that address.

People with a password, and an app without a service, get the same empty answer as before.

## The proof from the login

Authentik sends the browser back only if the app shows the proof (`id_token`) from the login again. Without it, a question for the way back is refused, and nobody is signed out there ([what was found](../../research/sign-in-services.md#signing-out-at-authentik)).

- **It is kept only in the memory of the server,** and never in the database, because it has the name, the address and the groups of somebody. It is kept for 2,000 sessions at most, and for no longer than a session can last.
- **It is used once,** when the session signs out. It goes through the page into the address at the service. It is the person's own, in their own browser.
- **Without it, the app asks for no way back.** That happens after a restart of Unlisted, and for a proof that is too long for an address. The browser then signs out at the service and stays there.

## What the page says

- **"Signed out there too" only if the service has answered.** The app gives each browser a new random text (`state`), and the tab remembers it. Only if the service sends the same one back, the page says that the service has answered. So no link can make it say so.
- **In every other case it says that they may still be signed in there:** the service was away or names no address, it showed an error, or somebody came back by themselves.
- **It never says more than the service did.** Whether its whole session has ended depends on its settings, and no answer says so. The page says that too.
- **The page starts nothing by itself.** Otherwise it could sign somebody in again at once.

## What nobody else can do

- **Nobody can be signed out with a link or by another website.** Signing out is still no `GET`, and needs the origin and the token of the page ([decision 0021](0021-signing-in-over-http.md)). `/signed-out` is the page to sign in, and whoever is signed in and opens it stays signed in.
- **No part of a request says where the browser goes.** The address is that of the service, checked as its others are: with `https` as soon as the service has it. The way back is made from `BASE_URL`.
- **A fault is only in the log,** once an hour, with the code for that fault (`SIGNIN-07` to `SIGNIN-11`). Whoever signs out cannot do anything about it.

**Limits that we know of**

- **After a restart of Unlisted,** people who signed in before it stay on the page of the service.
- **If the way back is not registered, Authentik shows an error and signs nobody out there.** The session here is over all the same. [The guide](../../wiki/sign-in-service.md#1-tell-the-service-about-unlisted) says which address to register.
- **The proof is in an address at the service,** because Authentik takes it in no other way. Its log can have it, and the browser can keep it in its own files. In the history that people see, it is only if the service shows an error there. Nobody can sign in to Unlisted with it, but it has the name, the address and the groups of the person.
- **A session that ends by itself,** or because an admin ends it, does not end at the service.

**Not chosen**

- **Storing the proof, sealed, with the session.** The way back would work after a restart too. But personal data would be in the database for each session, only for that.
- **Never asking for a way back.** It needs no proof. But people would always stay at the service, and the app could never say that it has answered.
- **Sending only the client id with the way back.** Authentik refuses that.
