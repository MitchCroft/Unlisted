# Releases

How Unlisted is versioned, packaged and described. The goal is a trustworthy history: for any release you can read what changed, which upstream version it ships, whether it migrates data, and how to go back.

## Versioning

- [Semantic versioning](https://semver.org/) with `v`-prefixed tags: `v0.3.0`. Pre-releases for milestone testing use `-rc.N`: `v0.3.0-rc.1`.
- The project stays on `0.x` until the owner calls it stable. While on `0.x`, a minor bump may include breaking changes, and the notes must say so.
- Each GitHub milestone is one planned version. Issues closed in the milestone are the release's history.
- A tag is never moved or deleted once published. A bad release is fixed forward with a patch release, and the notes of the bad one gain a warning.
- Every package in the workspace carries the release version. A check in the release pipeline fails when a `package.json` version differs from the tag.

## Channels

| Channel | Built when            | Image tags                                            | Use                                               |
| ------- | --------------------- | ----------------------------------------------------- | ------------------------------------------------- |
| edge    | every merge to `main` | `edge`, `sha-<commit>`                                | Testing only. May break or change without notice. |
| release | a `v*` tag is pushed  | `X.Y.Z`, `X.Y`, and `latest` for stable (non-rc) tags | Operation. Pin the exact `X.Y.Z` (or its digest). |

## What a release contains

- A container image on GitHub Container Registry (`ghcr.io/mitchcroft/unlisted`), built for `linux/amd64` and `linux/arm64`, with the standard OCI labels (version, source, commit, created), an SBOM and build provenance. A vulnerability scan with no unresolved serious findings is a condition of publishing.
- `docker-compose.yml` pinned to exactly that version, and `.env.example` with synthetic values only, attached to the GitHub release.
- Release notes (below).
- The pinned upstream version and its hash. The image installs upstream from `upstream.lock.json`, and the notes repeat it, because upstream is a moving part.

Nothing in an image or release asset may contain a secret, a real email address or personal data.

## Release notes

Release notes are the record people read back later, so they carry more than a commit list.

1. **A hand-written top section**, from the template below.
2. **Generated changes**, grouped by label (`.github/release.yml`). The text of each line is the pull request title, so titles are written for a reader of the changelog: plain, specific, in the imperative ("Show reply text on the request page", not "fix stuff").
3. **`CHANGELOG.md`** in the repository holds the same top section and the grouped lines for every release, newest first, in the [Keep a Changelog](https://keepachangelog.com/) layout. It is edited only by the release pull request, never by feature pull requests (that would make every agent conflict on one file).

### Template for the top section

```
## vX.Y.Z (YYYY-MM-DD)

**Highlights**: what this release lets people do, in a few lines.

**Upgrade notes**: anything an operator must do or know. "None" if nothing.
**Migrations**: database migrations included (yes/no, which), and the reminder that they are forward-only: to go back, restore the backup taken before upgrading and run the previous image.
**Pinned upstream**: version and hash of the upstream tool inside this image, and whether it changed since the last release.
**Security**: fixes, advisories, or "none".
**Breaking changes**: or "none".
**Known issues**: open problems a person would hit.
```

## Pull request rules that feed the notes

- The pull request title is the changelog line.
- Give each pull request one category label: `breaking-change`, `security`, `enhancement` (new capability), `bug`, or `docs`. Use `skip-changelog` for changes nobody running the app would care about (CI tweaks, refactors with no visible effect). Anything unlabelled lands under "Other changes".
- A pull request that changes configuration, environment variables, the data layout or a migration says so in its description, so the release author can write the upgrade notes.

## Cutting a release

An agent prepares the release pull request. The owner reviews it, merges it, and creates the tag, since publishing reaches beyond the repository.

1. Open a "Release checklist" issue (template) for the version and milestone.
2. Confirm the milestone's issues are closed or moved, and `main` is green.
3. Open a pull request titled "Release vX.Y.Z" that bumps every package version, writes the top section, and updates `CHANGELOG.md`. Label it `skip-changelog`.
4. The owner merges it and pushes the tag `vX.Y.Z` (a release candidate first, for a minor release).
5. The release workflow builds, scans and publishes the image, then creates the GitHub release with the notes and the compose assets. Check the result before announcing anything.
6. Run the released compose file on a clean machine once, against synthetic data, and tick the checklist.

## Owner settings

These are repository settings that agents cannot change:

- A tag ruleset for `v*` that blocks deleting and updating tags (and, if wanted, restricts creating them to the owner).
- Package visibility for the image on GitHub Container Registry.
