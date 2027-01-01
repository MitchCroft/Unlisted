# What sign-in services do

What was found out about sign-in services that people can use for Unlisted. Nothing here was tried with a real service yet ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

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

- **A proof that is too old is accepted.** Only its signature, its app and its issuer count. So the one from the sign-in works for as long as a session in Unlisted lasts.
- **The proof has to be in the address.** A form from another website is refused, because that view has no exception from the check for forged requests. Authentik answers with a redirect to its own page at once, so nobody sees the address with the proof in the history of the browser. Chromium keeps the address that a redirect began at all the same, for its own use (seen on 1 Jan 2027 with `FakeOidcService`). It is in the history that people see when the answer is `400`, and it is in the log of Authentik or a proxy before it, if that writes down whole addresses.
- **Coming back shows only that Authentik has answered.** A browser that was not signed in there any more is sent back just the same.

**What ends there depends on the provider.** Under **Advanced flow settings** it has an **Invalidation Flow**:

| The flow                                                         | What ends                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `default-provider-invalidation-flow`, which a new provider has   | Only the session for Unlisted. The next press of the button signs in again without a question |
| One with the stage "User Logout", as `default-invalidation-flow` | The whole session at Authentik, and with it those of other apps that it can sign out of       |

A way back is registered in the same list as the return address, with the kind **Post Logout** and the matching mode **Strict**.

## Signing out at any other service

The standard is OpenID Connect RP-Initiated Logout 1.0. `FakeOidcService` is as strict as Authentik. What else the standard says:

- The proof is recommended, and not required. Without it, a service should ask the person whether to sign out.
- The way back has to be registered, and the service has to return `state` with it.
- A service does not have to have any of this. Then its description has no `end_session_endpoint`.
