# Third-party notices

## fuck-data-brokers (upstream)

Unlisted runs the open-source tool [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers), published on PyPI as `fuck-data-brokers`, as an unmodified dependency at a pinned version. Its program code is not copied into this repository, but some of its data and wording is:

| Path                                                                                                                                                   | What comes from upstream                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| [`fixtures/upstream-states`](fixtures/upstream-states)                                                                                                 | Broker entries, and the letters and answers upstream wrote for made-up people                                                |
| [`fixtures/reply-corpus/corpus.json`](fixtures/reply-corpus/corpus.json)                                                                               | The 875 reply texts whose `id` starts with `upstream-`, from upstream's tests, some with names, addresses and links replaced |
| [`packages/upstream-adapter/src/jurisdictions/jurisdictions.generated.json`](packages/upstream-adapter/src/jurisdictions/jurisdictions.generated.json) | Law names, regulators, waiting times and full explanations of how to complain                                                |
| [`docs/research/jurisdiction-coverage.md`](docs/research/jurisdiction-coverage.md)                                                                     | Law names, regulators and waiting times                                                                                      |
| [`packages/upstream-adapter/src/mail-check/check_sender.py`](packages/upstream-adapter/src/mail-check/check_sender.py)                                 | The words by which it tells what a mail server's refusal is about                                                            |
| [`docs/design.md`](docs/design.md), [`docs/research/upstream-findings.md`](docs/research/upstream-findings.md)                                         | Short quotations, such as the warning shown before first letters                                                             |

Upstream's README says that its broker list is a public record published by the State of California and is not covered by its licence. It also says that the list has entries from the Oregon and Texas registries, and entries that upstream reviewed itself. Everything here that upstream wrote or compiled is used under its MIT licence:

```
MIT License

Copyright (c) 2026 The fuck_data_brokers contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

This text is an exact copy of the `LICENSE` file in the package `fuck-data-brokers` `1.0.0.post202701012339`. Check it against the pinned version whenever the pin changes, and add a row above whenever more of upstream's data or wording is copied here.
