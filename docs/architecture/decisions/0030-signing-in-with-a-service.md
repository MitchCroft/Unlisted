# 0030. How the app asks a sign-in service who somebody is

**Status:** accepted, 1 Jan 2027 (#158). What the owner decided about the service, the groups and the settings is in [the design](../../design.md#generic-oidc).

**The problem.** A sign-in service decides who gets into the app. A mistake in reading its answer lets a stranger in, and nobody notices. The app also connects to addresses that come from outside: the service names them itself.

**Decision.** `OidcSignIn` in `packages/auth-oidc` does it with the package `openid-client`, which does every check of the standard. None of them is switched off, and none is written again here. Around it are four things that the package leaves to whoever uses it.

1. **The signature of the proof is checked.** The package does not do that by default, because the standard lets an app trust the encrypted connection instead. The app asks for it, so that a mistake in the connection alone lets nobody in. Without `https` it protects little, because whoever can change the answer on its way can change the keys too. With it, a service that signs with the client secret (`HS256`) is refused, and so is a proof without a signature. Authentik is said to do the first when no signing key is chosen for the provider, so choose one.
2. **Every connection goes to an address that was looked at first.** The app looks the name up, asks `mayConnect` about every address of it, and connects to those and no others, as for mail servers ([decision 0020](0020-checked-mail-servers.md)). If nobody hands in a rule, only addresses on the internet are allowed. This is in `packages/outbound`, and messages through ntfy use it too ([decision 0036](0036-messages-through-ntfy.md)).
3. **Nobody can keep the app waiting or fill its memory.** An answer has 10 seconds and 1 MB. The time counts for everything that a service can answer, also for a change to another protocol, where Node ends the connection and never says so. A redirect is not followed, because the app would take its secret along. An answer that is too large is refused and never cut, because a group could be in the part that is missing.
4. **A login belongs to one browser and works once.** What the app has to remember (`state`, `nonce` and the PKCE verifier) stays in its memory for 15 minutes. The browser gets a random text for a cookie, which finds it again and is not in any address. So nobody can begin a login and let another person finish it.

**An error has a word for its cause and nothing secret or personal.** The package puts what it was looking at into its errors, such as tokens, the state and the whole proof. `ServiceSignInError` has one of a fixed list of words (`SERVICE_SIGN_IN_PROBLEMS`) and sometimes a code of Node, of the package or of the standard. With `another-issuer` it also has the address that the service gives itself (`namedIssuer`), so that the operator sees what to write. That is no secret. It is cut after 300 characters and has no hidden ones.

**What the app takes from the answer:**

- **The proof comes first.** The app asks for more at the service's address for that (`userinfo`) only if something is missing, as it is with Authelia since 4.39, and the answer has to be about the same person.
- **An address counts as verified only if the service says `true`,** in the same answer that has the address. If the operator takes the address from another field, `email_verified` says nothing about it, and the operator has to name the field that does.
- **Somebody without an address cannot sign in,** because nothing here works without one.
- **A refresh token, if there is one.** The app asks the same service with it later, and checks that answer in the same way ([decision 0033](0033-sessions-follow-the-service.md)).
- **Groups have to be a list of texts.** Missing is not the same as empty. Anything that is no list counts as missing. One text is not taken for the name of one group, because it can be several names in one. Some services leave the groups out when there are too many and name a place to ask instead. The app does not ask there, so that counts as missing.

**What it is stricter about than the package:** the service has to call itself by exactly the address in the settings, letter by letter. The package takes two ways to write one address for the same, such as `https://id.example.org` with and without a slash at the end. But the text in the settings is stored with each person, so if somebody tidied it up later, everybody would be somebody new. Many services, such as Authentik, end theirs with a slash. The package also makes an exception for Microsoft's address for all customers together and for Azure AD B2C. Use the address for one customer there.

**Limits that we know of:**

- The package reads the clock of the system itself. So the time of a proof cannot be set by the `Clock` of the app. The clocks may be 30 seconds apart.
- A restart ends the logins that have begun. Whoever was at the service at that moment presses the button again.
- The app does not use a proxy to reach the service.
- If the operator allows `http`, whoever can change what goes over the network between the app and the service can sign in as anybody. So it has to be allowed in so many words, and never counts for a service with `https`.
- A proof that is for this app alone and names another app in `azp` is accepted. The package compares `azp` only if there are several audiences, which the standard allows.
- The package keeps the keys of the service for 5 minutes, and asks for them again at most once a minute. So a key that the service has withdrawn can count for up to 5 more minutes, and a new one can take up to a minute.
- It was tried only with `FakeOidcService`, which was made from the standards, and with no real service.
- The client secret goes in a header unless the service takes it only in the form. A service that announces both and accepts one needs the setting `secretIn`.

**Why this package.** These checks are not something to write by hand. Its author has certified it with the OpenID Foundation, it is kept up to date, and it can be given another way to connect. It is MIT, and so are its two dependencies, which are by the same author and have none of their own.

**Not chosen.**

- **`fetch` for the connection.** It looks the name up itself, after the check, so the name can lead elsewhere by then.
- **The browser keeps `state`, `nonce` and the verifier in a sealed cookie.** It would survive a restart, but one login could be used twice.
