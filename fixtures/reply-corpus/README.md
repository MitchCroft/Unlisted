# Reply corpus

Broker reply texts with the class upstream's `replies.classify` gives them. The design's replay test reports each class change when upstream is bumped, so classifier drift is visible instead of silent. The corpus must hold anonymised real replies (names, addresses and ticket numbers removed) and grows whenever a misread is found.

[`seed.json`](seed.json) is the starting point. It holds only what was actually observed in the research; it must be extended from upstream's own tests and from real replies (task P0-8).

Observed on 29 Dec 2026 with PyPI `1.0.0.post202612281558`, from a sample of ten texts where six gave the expected class:

| Text (summarised) | Class given |
| --- | --- |
| Asks for a "government-issued photo ID" | `wants_id` (and a reply is queued) |
| Asks the person to click a verification link | `unclear` |
| Says the person has been "unsubscribed" | `unclear` |
| Asks for a "driver licence" | `unclear` |
| Out-of-office auto-reply | `received` |

The four other texts of the ten were not recorded. A misread is normal, which is why answers are held for review and `teach` exists.
