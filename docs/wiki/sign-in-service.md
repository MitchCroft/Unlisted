# Sign in with a service of your own

For whoever runs Unlisted. If you have a sign-in service at home, such as Authentik, people can use it for Unlisted too, and need no other password. Any service that speaks OpenID Connect should work. There can be one.

You set it up in two places: the service has to know Unlisted, and Unlisted has to know the service. Everything about it is in the settings of the container, so nobody can change by accident who gets in. An admin sees what is set under **Signing in** in the menu.

When something does not work, people see a code. [The troubleshooting page](troubleshooting.md) says what each one means. So far this was tried only with a service made for tests, and not with a real one ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

## Before you begin

- **Unlisted runs,** as [the installation](../install.md) says, and everybody opens it at one address. In this guide that is `https://unlisted.example.org`.
- **The container of Unlisted can reach the service** at the same address as the browsers of people.
- **Is Unlisted in use already?** People keep their accounts and can [connect them with the service](#connect-an-account-that-is-there-already). Leave passwords on until they have. **Whoever has another address in the service than in Unlisted must not press the button of the service before that:** they sign in with their password first, and connect the account under "Your account". Tell people so before they begin.

## 1. Tell the service about Unlisted

Every service asks for about the same:

| What                                                     | What to enter                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Kind of app                                              | A web app with a secret, often called "confidential"                               |
| Return address, or "redirect URI"                        | `https://unlisted.example.org/api/oidc/callback`, letter by letter                 |
| Address after signing out, or "post logout redirect URI" | `https://unlisted.example.org/signed-out`, letter by letter                        |
| What it may ask for, or "scopes"                         | `openid`, `profile`, `email` and `offline_access`                                  |
| Way to sign in, or "flow"                                | Authorization code. If there is a list of "grant types", "refresh token" too       |
| Key that the answers are signed with                     | One of the kind RS256 or ES256. Signing with the client secret does not work       |
| Groups                                                   | One for admins and one for everybody who may use Unlisted. The names are up to you |

Both addresses are the one in `UNLISTED_URL`, with `/api/oidc/callback` or `/signed-out` after it. An admin also finds them in Unlisted under **Signing in**. The service then gives you a **client ID** and a **client secret**, and it has an address of its own, often called the **issuer**.

### An example: Authentik

**Nobody has followed these steps with a real Authentik yet.** They were compared with its documentation and its source code for version 2026.11, in January 2027. In other versions, the names can differ a little. If a step is not right, please [say so](https://github.com/MitchCroft/Unlisted/issues).

1. Under **Directory > Groups**, make the groups `unlisted-admins` and `unlisted-users`. Leave off that their people are super-users of Authentik: Unlisted does not need that.
2. Add the people under **Directory > Users**: open somebody, and choose **Groups > Add to existing group**. Put yourself into `unlisted-admins`. Add people to these groups themselves, because Authentik does not tell Unlisted about a group above them.
3. Under **Applications > Applications**, press **New Application**. Name it `Unlisted`, with `unlisted` as the slug.
4. As the type of provider, take **OAuth2/OpenID Connect**, which is called **OAuth2/OIDC** in some places. Choose one of the authorization flows that are there.
5. As the client type, take **Confidential**. Copy the client ID and the client secret.
6. Add the redirect URI `https://unlisted.example.org/api/oidc/callback`, of the kind **Strict** and **Authorization**. If you leave it empty, Authentik takes the first address that comes along. Add a second one, `https://unlisted.example.org/signed-out`, of the kind **Strict** and **Post Logout**.
7. **See that a signing key is chosen,** such as the one that Authentik has made for itself. Without one, it signs with the client secret, and Unlisted refuses the answers (`SIGNIN-11`). Leave the **encryption key** empty, under **Advanced protocol settings**. Unlisted cannot read answers that are encrypted.
8. **Add the scope `offline_access` there,** to the **Selected Scopes**. Leave `openid`, `profile` and `email` among them: the names of the groups come with `profile`. If there is a list of **Grant Types**, see that **Refresh token** is on. Without the scope, people have to sign in again after 8 hours (`SIGNIN-14`). Without the grant type, they have to after about 15 minutes (`SIGNIN-15`). Leave the **issuer mode** as it is too: each provider has an issuer of its own.
9. **Switch off Include claims in id_token,** under **Advanced protocol settings**, if people should come back to Unlisted after signing out. Leave the **subject mode** as it is, "Based on the User's hashed ID". [Below](#signing-out) is why.
10. **Choose what signing out of Unlisted ends at Authentik.** By default that is only the session for Unlisted: the next person at the same computer can press the button and come in without a password. To end the whole session at Authentik, open the provider and choose `default-invalidation-flow` as the **Invalidation Flow**, under **Advanced flow settings**. Any flow with the stage "User Logout" does it. People then have to sign in again for their other apps too.
11. If you like, bind the two groups to the application. Authentik then keeps everybody else out by itself. With two groups, the **policy engine mode** of the application has to be **ANY**, or people would have to be in both. The groups in the settings of Unlisted count all the same.

The address for `OIDC_ISSUER` is then `https://auth.example.org/application/o/unlisted/`. **The slash at the end is a part of it.**

**From version 2025.10 on, Authentik says of each email address that it is not verified,** unless you change that there. [Its documentation](https://github.com/goauthentik/authentik/blob/version-2026.11/website/docs/add-secure-apps/providers/oauth2/verify-email-address.mdx) says how. For Unlisted this matters in two cases: with `OIDC_ALLOWED_DOMAINS` nobody new gets an account, and when somebody's address changes in Authentik, Unlisted keeps the old one.

**Other services** such as Keycloak, Authelia, Google or Microsoft Entra take the same steps under other names. Look which field has the groups. If the service does not know `offline_access`, leave it out: people then have to sign in again after 8 hours. If there is a list of grant types, allow "refresh token" too: without it, people have to sign in again after 15 minutes or after an hour, depending on the service (`SIGNIN-15`). With Microsoft, take the address for your own organisation.

## 2. Tell Unlisted about the service

1. Put the client secret into a file that only the app can read, in the folder with the compose file. Type this, paste the secret, and press Enter:

   ```sh
   (umask 077; read -r -s secret; printf '%s' "$secret" > oidc_secret.txt) && sudo chown 1000 oidc_secret.txt
   ```

2. Write this into [a file of your own](../install.md#settings-of-your-own), `docker-compose.override.yml`, with your own values:

   ```yaml
   services:
     unlisted:
       environment:
         OIDC_ISSUER: https://auth.example.org/application/o/unlisted/
         OIDC_CLIENT_ID: the-client-id
         OIDC_CLIENT_SECRET_FILE: /run/secrets/oidc_secret
         OIDC_NAME: Our home
         OIDC_ADMIN_GROUP: unlisted-admins
         OIDC_USER_GROUP: unlisted-users
         OIDC_AUTO_ACCOUNTS: 'true'
         OIDC_ALLOW_PRIVATE_ADDRESS: 'true'
       secrets:
         - oidc_secret

   secrets:
     oidc_secret:
       file: ./oidc_secret.txt
   ```

   **Leave out `OIDC_ALLOW_PRIVATE_ADDRESS` only if the service has an address on the internet.** A service in your own network needs it, or nobody can sign in with it: people see `APP-01`, and the log has `SIGNIN-08`.

   **If `.env` has a line `COMPOSE_FILE`, such as behind a proxy, write `:docker-compose.override.yml` at its end.** Otherwise Docker ignores your file without a word, and the page to sign in has no button for the service.

3. Run `docker compose up -d`. If a setting is missing or wrong, the app does not start, and `docker compose logs` says which one (`START-33` or `START-34`). A name that is spelled wrongly is refused too, and so is a setting without a value: otherwise, a group that got lost could let everybody in.

If Unlisted has its own key as a variable on your system ([Synology and others](../install.md)), do the same with this secret: use `OIDC_CLIENT_SECRET` in place of the file.

## 3. Sign in, and become the first admin

Open Unlisted. What you see depends on two settings:

| Your settings                                | Who becomes the first admin                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `OIDC_ADMIN_GROUP`, and passwords are on     | Either the first person of that group who signs in with the service, or whoever enters the code from the log |
| `OIDC_ADMIN_GROUP`, and passwords are off    | The first person of that group who signs in. There is no code                                                |
| No `OIDC_ADMIN_GROUP`, and passwords are on  | Only whoever enters the code from the log. Nobody becomes an admin through the service                       |
| No `OIDC_ADMIN_GROUP`, and passwords are off | Nobody could, so the app does not start (`START-34`)                                                         |

While passwords are on, the code is in the log of each start until an admin has a password: `docker compose logs | grep setupCode`.

After that you see a page that checks the settings. It also says whether the service answers.

## Who gets in

- **With `OIDC_USER_GROUP`, only people in that group, or in the one for admins.** Everybody else reads "You do not have access". Write the names of the groups exactly as the service does, also capitals.
- **Without `OIDC_USER_GROUP`, everybody whom the service signs in may use Unlisted.** With `OIDC_AUTO_ACCOUNTS`, each of them gets an account. With a service that is open to the world, such as Google, that is anybody. Use a group or `OIDC_ALLOWED_DOMAINS` there.
- **Without `OIDC_AUTO_ACCOUNTS`, nobody new gets in,** only the first admin. Others read "There is no account for you yet".
- **The group for admins decides who is an admin,** for everybody who comes through the service, when they sign in and while they are signed in. The last admin who can sign in keeps the right. The log says so (`SIGNIN-04`).
- **Somebody who has an account with a password already** is asked for that password once. See the next part.

## Connect an account that is there already

Somebody who has an account with a password can use the service for it too. Nothing in the account changes, and the password goes on working. There are two ways:

- **At the next sign-in.** They press the button of the service. If their address there is that of their account, Unlisted asks for the password of the account once. From then on the service is enough.
- **Under "Your account",** also with another address. They sign in with their password, choose "Connect with Our home", sign in there, see who they are, and enter their password once more. If the service lets them through with a sign-in from before, nothing is connected (`SIGNIN-16`), and they try again a minute later.

**If the address in the service is another one than in Unlisted, only the second way works, and it has to come first.** Unlisted cannot know who it is. So whoever presses the button of the service before that gets a second, empty account at once, if `OIDC_AUTO_ACCOUNTS` is on or passwords are off. Then the first account cannot be connected any more, because the person has the second one. To get out of that, they [choose a password](#choose-a-password-for-an-account-from-the-service) for the second one and disconnect it, and then connect the first one. Nothing in the first account is lost, and its password goes on working while passwords are on.

Each account goes with one person of the service. An admin who is not in `OIDC_ADMIN_GROUP` would be no admin any more after that, and the page says so first. Only the last admin keeps the right.

Under "Your account" somebody can also disconnect it again, with the password, as long as there is another way to sign in.

**Changing the password** of an account that has one is under "Your account" as well, while passwords are on. It signs the person out everywhere else, also where they came in with the service. An account without a password changes nothing here: its password is that of the service, until somebody chooses one here.

**Nobody gets into an account because of the same email address alone.** An account without a password, such as one from another service that you used before, cannot be connected yet.

### Choose a password for an account from the service

An account that somebody got by signing in with the service has no password here. While passwords are on, its owner can choose one under "Your account". Then they can also get in when the service does not work, and they can disconnect the account.

They press "Choose a password", sign in at the service once more, and choose one within 5 minutes. They are signed out everywhere else by that. Unlisted takes the password only if the service says that the same person has just signed in. So it is not enough to find an open browser.

**Somebody who is taken out of a group at the service can go on with such a password.** Disable their account in Unlisted as well: an admin opens **Accounts**, chooses it, and presses **Switch this account off**. If the service alone is to decide, set `PASSWORD_SIGN_IN` to `false`. Then nobody can choose one.

If it does not work, the page shows the code `SIGNIN-17`, and [the page about problems](troubleshooting.md#signin-17-somebody-could-not-choose-a-first-password) says what to do. Some services do not say when somebody signed in, and then it cannot work.

## When groups change

**A change of the groups reaches people who are signed in with the service, too.** While somebody uses Unlisted, it asks the service again every 15 minutes:

- **In none of the groups any more:** they are signed out.
- **No admin any more:** they lose that right, and stay signed in.
- **The service says no,** because it was told not to let them in, or does not know them any more: they are signed out. That can also happen once to somebody when an answer got lost on its way. Then they sign in again.
- **The service does not answer:** they go on for an hour at most after its last answer. After that they can go on as soon as it answers again.
- **The service gives no refresh token:** then Unlisted cannot ask, and people have to sign in again after 8 hours. The log says so (`SIGNIN-14`).

**Whoever signed in with a password is not asked about,** also when their account is connected. They stay signed in and keep their right, and can sign in with the password again, while passwords are on. Only when they come in with the service do the groups count, and then for the whole account.

To keep somebody out at once, disable their account in Unlisted. And write the groups into the settings of Unlisted, not only into the service: a rule there that counts only when somebody signs in does not reach those who are signed in.

## Signing out

Whoever came in through the service and presses "Sign out" is then sent to the service, to sign out there too. **Unlisted itself is over first, whatever the service does.** After that, one of these happens:

- **The service sends the browser back,** and Unlisted says that the service signed them out too. How much that is depends on its settings: with Authentik, it is only the session for Unlisted, unless you have changed the flow in step 10 above.
- **The browser stays on a page of the service.** Authentik signs them out there at once, and the page does not lead back. **Some other services ask first,** and sign people out only after they have said yes. Whoever closes the page before that is still signed in there. Unlisted asks for the way back only if what the service signed at the sign-in, the "ID token", has no personal details in it.
- **The service is away, or has no address for signing out.** Then the browser stays at Unlisted, and the page says that they may still be signed in at the service.

**To have people sent back from Authentik,** three things are needed:

1. The address after signing out is registered, as in step 6.
2. **Include claims in id_token** is off, as in step 9. Authentik takes the ID token only as a part of an address, and addresses stay in the history of the browser. With the switch on, the name, the email address and the groups would be in it. With the switch off, Unlisted asks Authentik for them directly, and signing in works as before.
3. The **subject mode** is the hashed ID or the UUID. The id of the user as a number, the username, the email address and the UPN count as personal details. **Do not change it when people have signed in already:** they would all be somebody new to Unlisted.

This was read in the source code of Authentik 2026.11, and not tried. With other services it is the same: as soon as the ID token has a field that Unlisted does not know as a technical one, people stay at the service.

**Does the service show an error after signing out?** People are signed out of Unlisted then, but not of the service.

- It may not know the address after signing out. Register it, as in step 1.
- The signing key of Unlisted in the service was changed after they signed in. It works again after the next sign-in.
- With Authentik, "access denied" means that this person may not use the application any more, such as after they were taken out of a group that is bound to it.

**Do people stay at the service although all of this is right?** That happens once to everybody who signed in before Unlisted was last started.

**Only the button does this.** When a session ends in another way, nobody is sent to the service: after a week without use, after another password was chosen, or when an admin disables the account. It is the same for a session that began with a password, also in an account that is connected. On a computer that several people use, sign out of the service there too.

## Only the service, without passwords

Add this to the settings above:

```yaml
PASSWORD_SIGN_IN: 'false'
```

Then the page to sign in has only the button, and everybody new whom the groups let in gets an account at the first sign-in. It needs `OIDC_ADMIN_GROUP`.

**In an app that is in use, let people [connect their accounts](#connect-an-account-that-is-there-already) first.** Each start says in the log how many accounts are not connected (`START-36`). Whoever still knows their password, and has the same address in the service, can connect it after the change too. **Whoever has another address there has to connect it before the change,** because afterwards the button gives them a second account. Nothing in the accounts is lost, and the change can be undone in the same way as in the next part.

## How to get back in

If the service is gone for longer, or a group is wrong and nobody is an admin:

1. Take `PASSWORD_SIGN_IN` out of your file, if it is there. Leave the `OIDC_` settings as they are: without them, everybody who came through the service is signed out.
2. Run `docker compose up -d`. If you have changed nothing, run `docker compose restart`.
3. If you have a password, sign in with it.
4. If no admin has a password, the log has a new code: `docker compose logs | grep setupCode`. Open Unlisted. If there is no admin at all, it asks for the code at once. Otherwise choose **I have the code from the log**. Make an admin with it. If your email address belongs to an account from the service, the page says that this will be a second account and asks once more. The second one begins empty, and the first one stays as it is.

An admin with a password is worth having for such a day, if passwords are on.

## All settings

They go under `environment:` in `docker-compose.override.yml`, as above. Values have no quotes of their own, but `true`, `false` and numbers need them in this file.

| Setting                      | Example                                            | What it does                                                                                                                               |
| ---------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `OIDC_ISSUER`                | `https://auth.example.org/application/o/unlisted/` | The address of the service, as it calls itself. Not the one that ends with `/.well-known/openid-configuration`                             |
| `OIDC_CLIENT_ID`             | `the-client-id`                                    | The name by which the service knows Unlisted                                                                                               |
| `OIDC_CLIENT_SECRET_FILE`    | `/run/secrets/oidc_secret`                         | The file with the secret                                                                                                                   |
| `OIDC_CLIENT_SECRET`         | `the-client-secret`                                | The secret itself, in place of the file                                                                                                    |
| `OIDC_NAME`                  | `Our home`                                         | What the button says: "Sign in with Our home". 60 characters at most                                                                       |
| `OIDC_ADMIN_GROUP`           | `unlisted-admins`                                  | Whoever is in it is an admin                                                                                                               |
| `OIDC_USER_GROUP`            | `unlisted-users`                                   | Only people in it, or in the one for admins, may use Unlisted                                                                              |
| `OIDC_AUTO_ACCOUNTS`         | `'true'`                                           | Somebody new gets an account at the first sign-in. Off if absent, and always on without passwords                                          |
| `OIDC_ALLOWED_DOMAINS`       | `example.org, family.example.org`                  | Only verified addresses at these domains get a new account                                                                                 |
| `PASSWORD_SIGN_IN`           | `'false'`                                          | Nobody signs in with a password                                                                                                            |
| `OIDC_ASK_AGAIN_MINUTES`     | `'5'`                                              | After so many minutes, the service is asked again about somebody who is signed in. From 1 to 30, and 15 if absent                          |
| `OIDC_SCOPES`                | `openid profile email groups`                      | What Unlisted asks for. `openid profile email` if absent, and `offline_access` by itself. Some services give the groups only with one more |
| `OIDC_GROUPS_CLAIM`          | `roles`                                            | The field of the answer that has the groups. `groups` if absent                                                                            |
| `OIDC_NAME_CLAIM`            | `nickname`                                         | The field that has the name. `name` if absent                                                                                              |
| `OIDC_EMAIL_CLAIM`           | `mail`                                             | The field that has the email address. `email` if absent                                                                                    |
| `OIDC_EMAIL_VERIFIED_CLAIM`  | `mail_verified`                                    | The field that says whether that address is verified. `email_verified` if absent. Set it too if you have set the one before                |
| `OIDC_SECRET_IN`             | `form`                                             | `header` or `form`: where Unlisted shows its secret. Only if the service refuses it (`SIGNIN-10`)                                          |
| `OIDC_ALLOW_PRIVATE_ADDRESS` | `'true'`                                           | The service is in your own network. Without it, Unlisted connects to addresses on the internet only (`SIGNIN-08`)                          |
| `OIDC_ALLOW_HTTP`            | `'true'`                                           | The service has no `https`. Read the next part first                                                                                       |

**Do not change `OIDC_ISSUER` later.** It is stored with everybody who has signed in, and with another address they are all somebody new to Unlisted. Each start then says how many accounts that concerns (`START-37`).

### A service without https

With `OIDC_ALLOW_HTTP`, whoever can change what goes through the network between Unlisted and the service can sign in as anybody, also as an admin. That is acceptable only at home, in a network where you trust every person and every device, or to try it out. Never use it over the internet or in a shared flat. Each start warns in the log (`START-35`).

### A certificate that you have made yourself

Unlisted does not accept it by itself, and has no switch for that. Give the container the certificate of the one who signed it:

```yaml
services:
  unlisted:
    environment:
      NODE_EXTRA_CA_CERTS: /certificates/home.pem
    volumes:
      - ./home.pem:/certificates/home.pem:ro
```
