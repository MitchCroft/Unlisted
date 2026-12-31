# Reply corpus

Broker reply texts with the class upstream's `replies.classify` gives them. Replaying them on a new upstream version shows every reply it reads differently, so a change in the classifier is visible instead of silent.

[`corpus.json`](corpus.json) has one entry to a line. The code is in `packages/upstream-adapter/src/reply-corpus`.

| Key | Meaning |
| --- | --- |
| `id` | Never reused or renumbered: reports name entries by it. |
| `source` | Where the text comes from. |
| `observedClass` | What upstream answered, right or wrong, in the version named at the top of the file. |
| `expectedClass` | What a careful reader would answer. Only where someone has judged it; most entries have none. |
| `text` | The reply. |

## Where the texts come from

- `upstream-…` (875): texts that upstream's own `tests/test_replies.py` passes to `classify` with no taught rule, letter or company, at commit `e60a35a`. Many are brokers' own wording that upstream had already anonymised. Left out: its letters quoted back sentence by sentence, texts over 3,000 characters, and calls with other arguments.
- `written-…` (47): short replies made up for this corpus, each with an expected class. They cover ordinary wording that upstream's tests do not, such as "driver licence".
- `research-001`: the ID request used in the 29 Dec 2026 research.

Before recording, addresses and links were moved to `example.org`, and two company names and two personal names were replaced. No class changed because of that.

There are no replies received by users of this app yet. Add one whenever a misread is found.

## Replaying

Unpack the upstream release first, in a new directory:

```
pip download --no-deps --only-binary=:all: -d <download directory> fuck-data-brokers==<exact version>
python3 -I -m zipfile -e <download directory>/<wheel file> <upstream directory>
```

Then run the replay with networking removed (`unshare -rn` on Linux):

```
UNLISTED_UPSTREAM_DIR=<upstream directory> unshare -rn npx vitest run --reporter=default packages/upstream-adapter/src/reply-corpus
```

The report is printed, and added to the job summary in GitHub Actions. Replies that would now close a request come first, because upstream stops chasing those.

- **Another version than the recorded one:** the test passes whatever changed. Read the report.
- **The recorded version:** any difference fails, because then the corpus itself is wrong.
- **`UNLISTED_UPSTREAM_DIR` not set:** the test is skipped and says so in the log. In CI it is always set, and the test fails if it is not.
- **This machine can reach another one:** the test fails before it starts upstream.

## After reviewing a new version

```
unshare -rn npx tsx packages/upstream-adapter/src/reply-corpus/record.ts <upstream directory>
```

This rewrites the version and every `observedClass`, and touches nothing else. Commit it with the version bump: the diff is one line per changed reply.

## Adding a reply

1. Remove every name, address, phone number, link and ticket number. Use `example.org` and made-up people. A test catches addresses, links (with or without `http`) and numbers of eight digits or more, but not names.
2. Add a line with a new `id`, the `source`, the `expectedClass` and any class as `observedClass`.
3. Run `record.ts` on the pinned version to fill in the real `observedClass`.

## Licence

The `upstream-…` texts are from [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers), Copyright (c) 2026 The fuck_data_brokers contributors, under the MIT licence reproduced in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
