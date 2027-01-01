# What sign-in services do when they are asked again

What was found out about sign-in services in connection with sessions that follow them ([decision 0033](../architecture/decisions/0033-sessions-follow-the-service.md)). Nothing here was tried with a real service yet ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

## Authentik

Read on 1 Jan 2027 in the public source, `goauthentik/authentik`: version 2026.11.1, and `main` at that time (`2027.2.0-rc1`), which does the same. Paths are below `authentik/providers/oauth2/`.

**The question was:** if somebody leaves a group, does Authentik say so to an app that comes with a refresh token, or only at the next sign-in?

**It says so, in both of its answers.**

- **The new proof** (`id_token`) is made anew for each refresh (`views/token.py`, `_issue_refresh_response`, which calls `IDToken.new`). That runs the scope mappings of the provider again, so the groups are those of that moment. This needs "Include claims in id_token", which is on unless somebody switches it off.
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

## Keycloak

Read on 1 Jan 2027 in the public source (`TokenManager.java`, `createOrUpdateOfflineSession`), and not tried. Whoever does not have the role `offline_access`, a person or an app, cannot get an offline token. Keycloak lets them sign in, and refuses only the code that the app brings: status 400 with `not_allowed`. That is no word of the standard. Without `offline_access` in the login, the same person gets in.

## Any other service

The standard leaves much open (OpenID Connect Core 1.0, sections 11 and 12), and `FakeOidcService` can do each of these:

- A service can answer a refresh without a proof. Then `userinfo` has to say who it is.
- It can give no other refresh token. Then the old one goes on.
- It can ignore `offline_access`, or refuse the whole login for it (`invalid_scope`, RFC 6749), also with another word, and also only when the app brings the code.
- It can give refresh tokens to an app that may not use them. The standard has `unauthorized_client` and `unsupported_grant_type` for that, and some answer `invalid_grant`. With status 401, `unauthorized_client` is about the secret at some services.
- Whether the groups in such an answer are new is up to the service. One that repeats the old ones cannot be noticed from outside.
