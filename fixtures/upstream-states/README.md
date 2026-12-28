# Upstream state fixtures

`state.json` files written by real upstream versions, for the adapter's state-reader and upgrade tests. All data is synthetic: the profile is "Upgrade Tester", `upg@example.org`, in Penrith NSW with the `australia` jurisdiction key, and the letters are drafts that were only ever sent to a local fake mail server.

| Folder | Written by | Notes |
| --- | --- | --- |
| `v1203/` | Upstream of 3 Dec 2026 | Keys: `profile`, `brokers`, `requests`, `mail`. No `lists` key. 3 requests. Has a queued `wants_id` answer in `mail`. |
| `v1209/` | Upstream of 9 Dec 2026 | Adds `lists`. 3 requests. |
| `v1216/` | Upstream of 16 Dec 2026 | 3 requests. |
| `head-after-load-v1216/` | The 28 Dec 2026 code (commit `e60a35a`, PyPI `1.0.0.post202612281558`) after loading the 16 Dec state | Shows what the current code writes: broker list refreshed to 1,023 entries and the `lists` key present. |

What the upgrade test showed (see [../../docs/research/upstream-findings.md](../../docs/research/upstream-findings.md)): the 3, 9 and 16 Dec states loaded in the 28 Dec code with requests, answers and dates preserved, no request key dropped, and `lists` as the only new key. There is no schema version field.

Rules for adding a fixture: record it from a real upstream run in a scratch `FDB_HOME`, use only synthetic people, and add one for every new supported upstream version. Never edit a fixture by hand.
