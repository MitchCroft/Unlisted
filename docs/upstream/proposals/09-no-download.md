# Use the shipped broker list without downloading

## For the owner (not for sending)

- **Matters to Unlisted: low.** Its network can simply block the address, and upstream falls back to the shipped list. This would make that clean, and allow a stricter network rule.
- **Checked by reading** `registry.fetch`, `registry.gather` and `roster.load_brokers`. That the tool falls back to the shipped list was seen in the first research.
- **Not checked:** the change has not been run, and the 60-second wait was read, not timed.

## Draft

**Title:** Let people use the shipped broker list without a download

**The problem**

`brokers` and `auto` always download California's registry, except for people in mainland China, Hong Kong, Macao and Taiwan. Other commands do it too, on the first run after the shipped lists change. There is no way to say no.

If the download fails, the shipped list is used, which is good. But a firewall that drops the connection silently, instead of refusing it, makes the run wait for the full 60 seconds of `registry.fetch`, for each address the name resolves to.

Some people would also rather not contact a registry from the computer they send from, or run the tool where only the mail server may be reached.

**How to reproduce**

1. On a computer whose firewall drops connections to `cppa.ca.gov`, use a made-up profile and run `brokers`.
2. It waits a minute or more, then loads the shipped list.

**The smallest change**

One place covers every command and the MCP server. At the top of `registry.fetch`:

```python
if os.environ.get('FDB_SHIPPED_LISTS'):
    raise errors.Oops('not downloaded, because FDB_SHIPPED_LISTS is set')
```

`registry.py` needs `import os`.

`gather` already treats that like a registry it cannot reach, so it keeps the shipped entries, and `brokers` says they came from "the list shipped with this tool". The README would add that newer entries then come only with an update of the tool.

A test for it, in `tests/test_broker_list.py`:

```python
def test_the_shipped_list_can_be_used_without_a_download(self):
    with mock.patch.dict(os.environ, {'FDB_SHIPPED_LISTS': '1'}), mock.patch('urllib.request.urlopen') as asked:
        result = roster.load_brokers(self.state)
    asked.assert_not_called()
    self.assertEqual(result['from'], 'the list shipped with this tool')
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People behind a strict firewall, and people who want to know exactly which addresses the tool contacts.
