# Unlisted

Ask data brokers to remove your information, and keep track of their replies.

Unlisted is a self-hostable web app for families and households. It wraps the open-source tool [f\*ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) so people who are not technical can send removal and opt-out requests, review the letters before they go, see which companies have answered, and get alerts when something needs them. Each person's data is kept separate, and it works with any mailbox, any OpenID Connect login provider (or plain local accounts), and any of several notification channels.

> **Status:** early development. The design and research are complete (see [docs](docs/README.md)); the application is being built. It is not usable yet.

## What it will do

- A guided setup for each person, with plain language throughout and a phone-friendly layout
- Draft the legal letters for their place (77 jurisdictions at the time of writing) and send them only after review
- Track every request and show what is waiting on you and what is waiting on the broker
- Read replies, store them, and turn them into clear action cards
- Alerts in the app and through ntfy, with room for other channels
- One container and one compose file, with SQLite by default

It says what brokers say ("they say deleted") and never claims a deletion on its own authority.

## Install

There is no release yet. [docs/install.md](docs/install.md) says how to build the image and start it with Docker Compose, to look around.

## Development

Development needs Node 22.18 or newer (or 24).

```
npm install
npm run check
```

Read [AGENTS.md](AGENTS.md) first if you are an AI agent, or [docs/README.md](docs/README.md) for the full documentation map.

## Licence

MIT. See [LICENSE](LICENSE). Unlisted installs the upstream tool unmodified; its licence is noted in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
