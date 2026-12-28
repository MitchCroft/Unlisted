# Upstream versioning and upgrades

Upstream is [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT), installed unmodified from PyPI as `fuck-data-brokers`. Rules and reasoning: [../design.md](../design.md), Upstream updates and testing; evidence: [../research/upstream-findings.md](../research/upstream-findings.md).

## Identity of a version

Upstream publishes every broker-list update as a PyPI post-release (for example `1.0.0.post202612281558`) while the code's own `VERSION` stays `1.0.0`. There are no git tags. The identity of a release is the **full post-release string**, and the lock file records that exact string and its hash.

The verified version is listed in `packages/upstream-adapter/src/supported-versions.ts`. The app refuses to start jobs on any other version.

## Rate of change (December 2026)

141 post-releases in 27 days, up to nine in one day. Of 177 non-merge commits from 16 to 28 Dec: 94 changed only code, 24 changed code and data, 23 only data, 36 neither. Most releases therefore include code, and the automatic path for data-only releases will rarely apply.

## Upgrade procedure

1. A scheduled job checks PyPI once a day for the newest release and opens one pull request for it (not one per release).
2. The job compares the new wheel with the pinned one. Only files under `data/` changed: a **data-only** release. Any `.py` file changed: a **code** release.
3. CI runs the adapter contract tests against the new version, using the fixtures in `fixtures/upstream-states` and the reply corpus.
4. A data-only release that passes merges on its own. A code release waits for a human to read the diff, with attention to network calls, credential handling and anything on the send path.
5. The deployment rebuilds the image. Before any job runs on the new version, the app snapshots every person's folder, so a bad release can be rolled back.
6. The first run after an upgrade is a dry run (`prepare` without sending) with a health check on the read model.

Data and code move together (fields such as `only` and `business` need code that reads them), so never copy new data files into older code.

## When a new version changes behaviour

A contract test fails. Do not silence it. Either update the adapter and the characterization test (and note the change in [../research/upstream-findings.md](../research/upstream-findings.md)), or hold the old pin and record why. Add a state fixture for the new version.

## Contributing back

Small changes that make the app's life easier are proposed upstream, never forked: `send --only REF`, non-interactive setup including alias and own domain, `list --json`, a no-network flag for `brokers` and `auto`, a state schema version, an option to keep reply text, and a consent flag option. Upstream's maintainer has declined some larger changes (a browser GUI, relay mode), so keep proposals small and in upstream's style.
