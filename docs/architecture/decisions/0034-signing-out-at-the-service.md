# 0034. Signing out at the sign-in service too

**Status:** accepted, 1 Jan 2027 (#531). The owner decided that signing out of Unlisted also signs out at the service, and on 2 Jan 2027 what may go along to it. This page says how, and what the app can know about it.

**The problem.** The session here ended, and the one at the service went on. On a computer that several people use, the next one pressed the button and came in as the person before.

**Decision.** Whoever came in through the service is sent to its address for signing out, after the session here is over. The service sends the browser back to `/signed-out`, and the page says what is known.

1. `DELETE /api/session` ends the session. That is the first thing, and nothing that the service does can stop it.
2. Only then the server asks the service for its description, and makes the address with the one that it names there (`end_session_endpoint`). It asks each time, so nobody is sent to a service that has gone since. It waits at most 3 seconds.
3. The page clears itself and tells the other tabs, as before. Then it goes to that address.

People with a password, and an app without a service, get the same empty answer as before.

## The proof from the login

Authentik sends the browser back only if the app shows the proof (`id_token`) from the login again, and it takes that only in an address. Without it, a question for the way back is refused, and nobody is signed out there ([what was found](../../research/sign-in-services.md#signing-out-at-authentik)). That address stays in the history of the browser, on a computer that several people may use.

**So the proof goes along only if it holds no name, email address, username, group or anything else about a person.** Otherwise the app leaves out the proof and the way back. Authentik then signs the person out and keeps them on its page. By the standard, a service may ask the person first, because it has no proof of who asks. The guide says what to change at the service to come back.

- **The app goes by a list of what may be in it** (`saysNothingPersonal`): the fields of the standard for the sign-in itself, each in the form that it has to have. Everything else counts as personal: a field that nobody knows, one inside another one, and a proof that cannot be read. So a new field of a service can only lead to too little, and never to a name in an address.
- **The id of the account (`sub`) has to be a UUID or a hash.** Some services put the username or the address there. A number or a short text may be one that somebody knows a person by, and the app cannot tell, so it counts as personal.
- **A proof that says something about a person never leaves the part that talks to the service** (`packages/auth-oidc`). The one that does is never stored or logged, and is in no error.

**It is kept only in the memory of the server, for as long as the session goes on** (`SignOutProofs`). It is used once, when somebody presses "Sign out". Sessions end in many other ways, and none of them has to think of it: once a minute, while there is any, the app looks in the database which of these sessions go on, and forgets the rest. That also holds for sessions that are over and that nobody has removed yet.

- **Nobody takes the place of somebody else.** An account has at most 20, as it has sessions. All together there are at most 2,000. With more, the oldest one of the same account goes, and a new account gets none until there is room.
- **Somebody who had to enter a password after the service** ([decision 0035](0035-connecting-accounts.md)) has one too. Until the password is there, it waits with them.
- **Without it, the app asks for no way back.** That happens after a restart of Unlisted as well, and for a proof that is too long for an address.

## How a session ends

Only a press on "Sign out" leads to the service. Every other way leaves the browser where it is:

| How it ends                                             | At the service                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| "Sign out", in a session that began at the service      | Signs out there too                                                      |
| "Sign out", in a session that began with a password     | Nothing. The page says that they may still be signed in there            |
| A new or a first password, or disconnecting the service | Nothing. The browser goes on with a session that began with the password |
| An admin disables the account                           | Nothing                                                                  |
| The service says no when it is asked again              | Nothing                                                                  |
| By time, or as one more than 20                         | Nothing                                                                  |

Whoever presses "Sign out" in a page from before, when the session is over by time but still in the database, goes there too, without a way back.

## What the page says

- **"Signed out there too" only if the service has answered.** The app gives each browser a new random text (`state`), and the tab remembers it. Only if the service sends the same one back, the page says that the service has answered. So no link can make it say so.
- **In every other case it says that they may still be signed in there:** the service was away or names no address, it kept the browser or showed an error, or somebody came back by themselves.
- **It never says more than the service did.** Whether its whole session has ended depends on its settings, and no answer says so. The page says that too.
- **The page starts nothing by itself.** Otherwise it could sign somebody in again at once.

## What nobody else can do

- **Nobody can be signed out with a link or by another website.** Signing out is still no `GET`, and needs the origin and the token of the page ([decision 0021](0021-signing-in-over-http.md)). `/signed-out` is the page to sign in, and whoever is signed in and opens it stays signed in.
- **No part of a request says where the browser goes.** The address is that of the service, checked as its others are: with `https` as soon as the service has it. The way back is made from `BASE_URL`.
- **A fault is only in the log,** once an hour, with the code for that fault (`SIGNIN-07` to `SIGNIN-11`). Whoever signs out cannot do anything about it.

**Limits that we know of**

- **After a restart of Unlisted,** people who signed in before it stay on the page of the service.
- **If the way back is not registered, and the application has another one registered, Authentik shows an error and signs nobody out there.** With none registered, it signs out and keeps the browser. The session here is over all the same. [The guide](../../wiki/sign-in-service.md#1-tell-the-service-about-unlisted) says which address to register.
- **A service that asks first signs out only whoever says yes.** Somebody who closes its page before that is still signed in there.
- **With Authentik as it is set by default, people stay at the service,** because "Include claims in id_token" is on. The guide says so.
- **A proof without personal details still stays in the history of the browser,** and in the log of the service. It has the id of the account there, which says nothing by itself, and the times of the login. Nobody can sign in to Unlisted with it.
- **What a service puts into a field of the standard is up to the service.** The app looks at the form of it, and not at what it means: a username of 32 letters from a to f would pass as a hash.
- **A proof can stay up to a minute after its session,** and longer while the database does not answer.
- **Somebody whom Authentik does not let into the application any more** reads "access denied" there, and is not signed out.
- **A session that ends in another way than by the button** does not end at the service, see above.

**Not chosen**

- **Sending every proof.** The name, the address and the groups would be in the history of the browser, for the next person at that computer.
- **A list of fields that may not be there.** A field that we do not know would get through.
- **Sending the proof in a form.** Authentik refuses that from another website.
- **Storing the proof, sealed, with the session.** The way back would work after a restart too. But one more thing would be in the database for each session, only for that.
- **Ending the proof in each place that ends a session.** One that somebody forgets would leave it there, and nobody would notice. Looking once a minute holds for all of them, also for another process.
- **Never asking for a way back.** It needs no proof. But people would always stay at the service, and the app could never say that it has answered. That is how it is now for a service that puts personal details into its proof.
- **Sending only the client id with the way back.** Authentik refuses that.
