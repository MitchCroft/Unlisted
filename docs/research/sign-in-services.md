# What sign-in services do

What was found out about sign-in services in connection with sessions that follow them ([decision 0033](../architecture/decisions/0033-sessions-follow-the-service.md)), with a sign-in that has to be a new one ([decision 0035](../architecture/decisions/0035-connecting-accounts.md#a-first-password)), and with signing out there too ([decision 0034](../architecture/decisions/0034-signing-out-at-the-service.md)). Nothing here was tried with a real service yet ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

## Authentik

Read on 1 Jan 2027 in the public source, `goauthentik/authentik`: version 2026.11.1, and `main` at that time (`2027.2.0-rc1`), which does the same. Paths are below `authentik/providers/oauth2/`.

**The question was:** if somebody leaves a group, does Authentik say so to an app that comes with a refresh token, or only at the next sign-in?

**It says so, in both of its answers.**

- **The new proof** (`id_token`) is made anew for each refresh (`views/token.py`, `_issue_refresh_response`, which calls `IDToken.new`). That runs the scope mappings of the provider again, so the groups are those of that moment. This needs "Include claims in id_token", which is on unless somebody switches it off. [Signing out](#what-the-proof-of-authentik-has-in-it) is a reason to do that.
- **The answer at `userinfo`** runs the same mappings at each question (`views/userinfo.py`, `get_claims`). `OidcSignIn` asks there when the proof does not have the groups, so it works without that switch too.

The groups are in the mapping for `profile`: `[group.name for group in request.user.groups.all()]` (`blueprints/system/providers-oauth2.yaml`).

**What has to be switched on.** Both belong to the provider of the app:

| What                               | If it is missing                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The scope mapping `offline_access` | There is no refresh token. The sign-in works: a scope that Authentik does not know for the app is left out, and not refused. `scopes_supported` names it only when it is there                                                 |
| The grant type "Refresh token"     | There is a refresh token, but each question with it is answered with `invalid_grant`. The page for a new provider has it on. One that is made in another way, such as by a blueprint, has no grant types unless they are named |

The person is not asked anything more for it.

**How long a refresh token works.** All of these can be changed for the provider:

- 30 days. It goes on when the person signs out of Authentik or their session there ends.
- Each question replaces it. The old one works for 30 seconds more, for an app that did not get the answer. After that, the old one is refused, and so are all that came after it.
- When somebody is deactivated, their refresh tokens are deleted. The answer is then `invalid_grant`, as for one that nobody knows.
- Without a `scope` in the question, those of the sign-in count.

**What this means for the app:**

- A question that got no answer should be repeated within 30 seconds. The app does that after 20.
- `invalid_grant` has several meanings, and the service does not say which. So the session ends each time, also after an answer that was lost.

**When somebody signed in, and how to ask for a new sign-in.** Read on the same day in the same two versions:

- **It gives `auth_time`** in every ID token, in whole seconds, beside `iat` (`id_token.py`, `IDToken.new`). It is the time when this person signed in to this session of Authentik (`views/authorize.py`, `create_code`), and not that of the button in the app. A refresh keeps the old one.
- **`max_age`** is a number of seconds. If the last sign-in is longer ago, the person has to sign in again. `0` counts as `prompt=login`. Anything that is no number is refused with `invalid_request`.
- **`prompt=login`** asks for a new sign-in, as in the standard.

The app asks for both, and goes only by `auth_time`. Nothing has to be set up in Authentik for it.

## Keycloak

Read on 1 Jan 2027 in the public source (`TokenManager.java`, `createOrUpdateOfflineSession`), and not tried. Whoever does not have the role `offline_access`, a person or an app, cannot get an offline token. Keycloak lets them sign in, and refuses only the code that the app brings: status 400 with `not_allowed`. That is no word of the standard. Without `offline_access` in the login, the same person gets in.

It knows `prompt=login` and `max_age` (`OIDCLoginProtocol.java`, `requireReauthentication`, on `main`). `auth_time` comes from a mapper in the client scope `basic` (`OIDCLoginProtocolFactory.java`), so a client without that scope gives none.

## Is a sign-in a new one?

The standard (OpenID Connect Core 1.0, sections 2 and 3.1.2.1) has three things for it, and the app uses all of them for somebody who chooses a first password or connects their account:

- **`prompt=login` asks for a new sign-in.** The service should do it, and the answer does not say whether it did.
- **`max_age` says how old a sign-in may be.** A service that knows it has to put `auth_time` into the proof as well. The app sends 60 seconds, and not 0, which some services read in another way.
- **`auth_time` is when the person signed in.** Only with this can the app tell. It has to be there if `max_age` was sent, and otherwise each service decides. Without it, nobody gets a first password, and connecting goes on ([#567](https://github.com/MitchCroft/Unlisted/issues/567)). One that is there has to be a number in seconds, and not in the future by more than the 30 seconds that clocks may be apart.

`FakeOidcService` can leave `auth_time` out, and give an old one. What counts as signing in (a password, a passkey, a second factor) is up to each service, and no app can see that. Services other than the two above were not looked at.

## Any other service

The standard leaves much open (OpenID Connect Core 1.0, sections 11 and 12), and `FakeOidcService` can do each of these:

- A service can answer a refresh without a proof. Then `userinfo` has to say who it is.
- It can give no other refresh token. Then the old one goes on.
- It can ignore `offline_access`, or refuse the whole login for it (`invalid_scope`, RFC 6749), also with another word, and also only when the app brings the code.
- It can give refresh tokens to an app that may not use them. The standard has `unauthorized_client` and `unsupported_grant_type` for that, and some answer `invalid_grant`. With status 401, `unauthorized_client` is about the secret at some services.
- Whether the groups in such an answer are new is up to the service. One that repeats the old ones cannot be noticed from outside.

## Signing out at Authentik

Read on 1 Jan 2027 in the public source, `goauthentik/authentik`: version 2026.11.1, and `main` at that time (`2027.2.0-rc1`), which does the same. The code is in `authentik/providers/oauth2/views/end_session.py`.

**The question was:** does Authentik need the old proof (`id_token_hint`) to sign somebody out and to send the browser back? Or is the client id enough?

**To sign out, it needs nothing. To send the browser back, it needs the proof.** And a way back that it does not accept stops all of it:

| What the browser brings along                                | What Authentik does                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| No `post_logout_redirect_uri`                                | Signs out, and keeps the browser on a page of its own                                              |
| One that is registered, and the proof                        | Signs out, and sends the browser back, with the `state` that it was given                          |
| One without the proof                                        | `400`, and **nobody is signed out**, if the provider has any way back registered                   |
| One that is not registered, and the provider has others      | `400`, and **nobody is signed out**                                                                |
| Any, and the provider has none registered                    | Signs out, and keeps the browser                                                                   |
| A proof with a wrong signature, or for another app or issuer | `400`, and **nobody is signed out**. That also happens when the signing key was changed since then |
| Anything, for somebody who may not use the application now   | "Access denied", and **nobody is signed out** (`PolicyAccessView.dispatch`)                        |

- **A proof that is too old is accepted.** Only its signature, its app and its issuer count. So the one from the sign-in works for as long as a session in Unlisted lasts.
- **The proof has to be in the address.** A form from another website is refused, because that view has no exception from the check for forged requests.
- **The address with the proof stays in the history that people see,** also when everything goes well. Authentik sends the browser to a page of its own first and keeps the whole query (`to_redirect` in `authentik/flows/planner.py`, `redirect_with_qs`). That page goes on with a script (`RedirectStage.ts`, `location.assign`). In Chromium, with a made-up service that does the same, the address was in the "back" list of the tab and in the history. It can also be in the log of Authentik or of a proxy before it.
- **Coming back shows only that Authentik has answered.** A browser that was not signed in there any more is sent back just the same.

**What ends there depends on the provider.** Under **Advanced flow settings** it has an **Invalidation Flow**:

| The flow                                                         | What ends                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `default-provider-invalidation-flow`, which a new provider has   | Only the session for Unlisted. The next press of the button signs in again without a question |
| One with the stage "User Logout", as `default-invalidation-flow` | The whole session at Authentik, and with it those of other apps that it can sign out of       |

A way back is registered in the same list as the return address, with the kind **Post Logout** and the matching mode **Strict**.

### What the proof of Authentik has in it

Read in the same source, version 2026.11.1 (`id_token.py`, `IDToken.new` and `to_dict`), and not tried.

**With "Include claims in id_token", which is on by default,** it has all that the scope mappings say: the name, the email address, the username and the groups.

**Without it, only this:**

| Field                        | What it is                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `iss`, `aud`                 | The provider and the client id                                                                  |
| `sub`                        | The id of the account, see below                                                                |
| `exp`, `iat`, `auth_time`    | Times. `auth_time` is there too, so choosing a first password works as before                   |
| `acr`, `amr`                 | How somebody signed in, in fixed words such as `pwd` and `mfa`                                  |
| `nonce`, `at_hash`, `c_hash` | For the checks of this one login                                                                |
| `sid`                        | A hash of the session                                                                           |
| `jti`                        | A random text                                                                                   |
| `act`, `cnf`, in rare cases  | On whose behalf, and with which key. Unlisted uses neither, and counts both as personal details |

**What `sub` is, the provider says with its subject mode.** The hashed ID, which is the default, and the UUID say nothing about anybody. The others are a small number, the username, the email address and the UPN.

Unlisted then gets the name, the address and the groups from `userinfo`, which it asks as soon as one of them is missing in the proof.

## Signing out at any other service

The standard is OpenID Connect RP-Initiated Logout 1.0. `FakeOidcService` is as strict as Authentik, and a browser goes through a page of its own too. What else the standard says:

- The proof is recommended, and not required. Without it, a service should ask the person whether to sign out. So at some of them there is one more press.
- The way back has to be registered, and the service has to return `state` with it.
- A service does not have to have any of this. Then its description has no `end_session_endpoint`.
