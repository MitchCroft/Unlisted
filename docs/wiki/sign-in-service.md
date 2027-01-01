# Sign in with a service of your own

For whoever runs Unlisted. If you have a sign-in service at home, such as Authentik, people can use it for Unlisted too, and need no other password. Any service that speaks OpenID Connect should work. There can be one.

You set it up in two places: the service has to know Unlisted, and Unlisted has to know the service. Everything about it is in the settings of the container, so nobody can change by accident who gets in. An admin sees what is set under **Signing in** in the menu.

When something does not work, people see a code. [The troubleshooting page](troubleshooting.md) says what each one means. So far this was tried only with a service made for tests, and not with a real one ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

## Before you begin

- **Unlisted runs,** as [the installation](../install.md) says, and everybody opens it at one address. In this guide that is `https://unlisted.example.org`.
- **The container of Unlisted can reach the service** at the same address as the browsers of people.
- **Is Unlisted in use already? Then leave passwords on.** An account with a password cannot be connected with the service yet ([#449](https://github.com/MitchCroft/Unlisted/issues/449)). Without passwords, whoever has such an account is locked out, also an admin. With passwords on, they go on as before.

## 1. Tell the service about Unlisted

Every service asks for about the same:

| What                                                     | What to enter                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Kind of app                                              | A web app with a secret, often called "confidential"                               |
| Return address, or "redirect URI"                        | `https://unlisted.example.org/api/oidc/callback`, letter by letter                 |
| Address after signing out, or "post logout redirect URI" | `https://unlisted.example.org/signed-out`, letter by letter                        |
| What it may ask for, or "scopes"                         | `openid`, `profile` and `email`                                                    |
| Way to sign in, or "flow"                                | Authorization code                                                                 |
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
8. Leave the scopes there as they are, with `openid`, `profile` and `email` among them. The names of the groups come with `profile`. Leave the **issuer mode** as it is too: each provider has an issuer of its own.
9. **Choose what signing out of Unlisted ends at Authentik.** By default that is only the session for Unlisted: the next person at the same computer can press the button and come in without a password. To end the whole session at Authentik, open the provider and choose `default-invalidation-flow` as the **Invalidation Flow**, under **Advanced flow settings**. Any flow with the stage "User Logout" does it. People then have to sign in again for their other apps too.
10. If you like, bind the two groups to the application. Authentik then keeps everybody else out by itself. With two groups, the **policy engine mode** of the application has to be **ANY**, or people would have to be in both. The groups in the settings of Unlisted count all the same.

The address for `OIDC_ISSUER` is then `https://auth.example.org/application/o/unlisted/`. **The slash at the end is a part of it.**

**From version 2025.10 on, Authentik says of each email address that it is not verified,** unless you change that there. [Its documentation](https://github.com/goauthentik/authentik/blob/version-2026.11/website/docs/add-secure-apps/providers/oauth2/verify-email-address.mdx) says how. For Unlisted this matters in two cases: with `OIDC_ALLOWED_DOMAINS` nobody new gets an account, and when somebody's address changes in Authentik, Unlisted keeps the old one.

**Other services** such as Keycloak, Authelia, Google or Microsoft Entra take the same steps under other names; look which field has the groups, and with Microsoft take the address for your own organisation.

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
- **The group for admins decides who is an admin,** for everybody who comes through the service, each time that they sign in. The last admin who can sign in keeps the right. The log says so (`SIGNIN-04`).
- **Somebody who has an account with a password already** goes on with the password. The service does not let them in with the same email address (`SIGNIN-03`), because Unlisted cannot know whether it is the same person.

**Taking somebody out of a group does not sign them out.** Unlisted asks the service only when somebody signs in. Until then they stay in, and an admin stays an admin, for 30 days at most. To make that shorter, set `SESSION_MAX_HOURS`, for example to `24`.

## Signing out

Whoever came in through the service and signs out of Unlisted is then sent to the service, to sign out there too. Unlisted itself is over first, whatever the service does. After that, the service sends the browser back to Unlisted, and the page says what is known:

- **The service says that it signed them out too.** How much that is depends on its settings: with Authentik, it is only the session for Unlisted, unless you have changed the flow in step 9 above.
- **They may still be signed in there.** The service was away, has no address for signing out, or did not send them back. On a computer that several people use, they have to sign out of the service themselves.

**Does the service show an error after signing out?** Then it most likely does not know the address after signing out. Register it there, as in step 1. People are signed out of Unlisted then, but not of the service.

**Do people stay on a page of the service?** That happens once to everybody who signed in before Unlisted was last started, and always if no address after signing out is registered at Authentik. They are signed out. The page just does not lead back.

Whoever signs in with a password notices nothing of all this.

## Only the service, without passwords

Add this to the settings above:

```yaml
PASSWORD_SIGN_IN: 'false'
```

Then the page to sign in has only the button, and everybody new whom the groups let in gets an account at the first sign-in. It needs `OIDC_ADMIN_GROUP`.

**Do not do this in an app that is in use before [#449](https://github.com/MitchCroft/Unlisted/issues/449) is there.** All accounts with a password would be locked out, also those of admins. Each start says so in the log (`START-36`). Nothing is lost, and it can be undone in the same way as in the next part.

## How to get back in

If the service is gone for longer, or a group is wrong and nobody is an admin:

1. Take `PASSWORD_SIGN_IN` out of your file, if it is there. Leave the `OIDC_` settings as they are: without them, everybody who came through the service is signed out.
2. Run `docker compose up -d`. If you have changed nothing, run `docker compose restart`.
3. If you have a password, sign in with it.
4. If no admin has a password, the log has a new code: `docker compose logs | grep setupCode`. Open Unlisted. If there is no admin at all, it asks for the code at once. Otherwise choose **I have the code from the log**. Make an admin with it. Take an email address that has no account yet.

An admin with a password is worth having for such a day, if passwords are on.

## All settings

They go under `environment:` in `docker-compose.override.yml`, as above. Values have no quotes of their own, but `true`, `false` and numbers need them in this file.

| Setting                      | Example                                            | What it does                                                                                                                |
| ---------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`                | `https://auth.example.org/application/o/unlisted/` | The address of the service, as it calls itself. Not the one that ends with `/.well-known/openid-configuration`              |
| `OIDC_CLIENT_ID`             | `the-client-id`                                    | The name by which the service knows Unlisted                                                                                |
| `OIDC_CLIENT_SECRET_FILE`    | `/run/secrets/oidc_secret`                         | The file with the secret                                                                                                    |
| `OIDC_CLIENT_SECRET`         | `the-client-secret`                                | The secret itself, in place of the file                                                                                     |
| `OIDC_NAME`                  | `Our home`                                         | What the button says: "Sign in with Our home". 60 characters at most                                                        |
| `OIDC_ADMIN_GROUP`           | `unlisted-admins`                                  | Whoever is in it is an admin                                                                                                |
| `OIDC_USER_GROUP`            | `unlisted-users`                                   | Only people in it, or in the one for admins, may use Unlisted                                                               |
| `OIDC_AUTO_ACCOUNTS`         | `'true'`                                           | Somebody new gets an account at the first sign-in. Off if absent, and always on without passwords                           |
| `OIDC_ALLOWED_DOMAINS`       | `example.org, family.example.org`                  | Only verified addresses at these domains get a new account                                                                  |
| `PASSWORD_SIGN_IN`           | `'false'`                                          | Nobody signs in with a password                                                                                             |
| `OIDC_SCOPES`                | `openid profile email groups`                      | What Unlisted asks for. `openid profile email` if absent. Some services give the groups only with one more                  |
| `OIDC_GROUPS_CLAIM`          | `roles`                                            | The field of the answer that has the groups. `groups` if absent                                                             |
| `OIDC_NAME_CLAIM`            | `nickname`                                         | The field that has the name. `name` if absent                                                                               |
| `OIDC_EMAIL_CLAIM`           | `mail`                                             | The field that has the email address. `email` if absent                                                                     |
| `OIDC_EMAIL_VERIFIED_CLAIM`  | `mail_verified`                                    | The field that says whether that address is verified. `email_verified` if absent. Set it too if you have set the one before |
| `OIDC_SECRET_IN`             | `form`                                             | `header` or `form`: where Unlisted shows its secret. Only if the service refuses it (`SIGNIN-10`)                           |
| `OIDC_ALLOW_PRIVATE_ADDRESS` | `'true'`                                           | The service is in your own network. Without it, Unlisted connects to addresses on the internet only (`SIGNIN-08`)           |
| `OIDC_ALLOW_HTTP`            | `'true'`                                           | The service has no `https`. Read the next part first                                                                        |

**Do not change `OIDC_ISSUER` later.** It is stored with everybody who has signed in, and with another address they are all somebody new to Unlisted.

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
