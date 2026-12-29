# Keep the text of replies

## For the owner (not for sending)

- **Matters to Unlisted: high.** The design stores the text of replies beside each request, and prefers this route because upstream already matches replies and checks for forgeries. Without it, the app needs its own mailbox reader.
- **Checked by reading** `replies.read_reply`, `inbound.py` and `storage.outbox`.
- **Not checked:** the change has not been run. Nobody here has run upstream against a mailbox yet either.
- **A limit:** it keeps only replies upstream accepts as an answer to a request. Mail it leaves for you to read is not kept.
- **Privacy:** replies can hold personal details, so it must be off unless someone turns it on.

## Draft

**Title:** Let people keep the text of the replies it reads

**The problem**

After `inbox`, `auto --inbox` or `reply`, the records keep what a reply was taken to mean, such as "Reply: refused.", and the company's own number for the request. The words are not kept.

That matters later:

- **A complaint.** When `chase` says where to complain, it tells you to include "anything the broker wrote back". The tool does not have it.
- **A misreading.** The rules can be wrong, and there is nothing in the records to check them against.

The mail is still in the mailbox, unless it was deleted or moved. But then you have to find it by hand among hundreds, and a reply pasted into `reply` may not be there at all.

**How to reproduce**

1. With a made-up profile and one letter marked as sent, run `reply` and paste `We are unable to delete your data.`
2. Look in `state.json` and the `outbox` folder. The sentence is in neither.

**The smallest change**

Off unless it is turned on. In `replies.read_reply`, after the reply is logged:

```python
if os.environ.get('FDB_KEEP_REPLIES'):
    kept = len(list(storage.outbox(ref + '-request.eml').parent.glob(ref + '-reply-*.txt'))) + 1
    with storage.private_output(storage.outbox(ref + '-reply-' + str(kept) + '.txt')) as file:
        file.write(str(text).encode('utf-8'))
```

- `replies.py` needs `import os`.
- `storage.outbox` takes only `.eml` and `.html` names, so it would need `.txt` as well.
- `private_output` already writes a file only its owner can read.
- The text is cut at `READ_LIMIT`, as it is for the rules.
- `noid` calls `read_reply` with a sentence of its own, which should not be kept as if the company wrote it.
- "Where your data lives" in the README and section 9 of the policy would say that the files exist.

A saved setting instead of an environment variable would work too, if you prefer that.

A test for it, in `tests/test_replies.py`:

```python
def test_a_reply_is_kept_only_when_asked(self):
    request = self.sent_request()
    outbox = Path(self.folder.name, 'outbox')
    replies.read_reply(self.state, request['ref'], 'We received your request.')
    self.assertEqual(list(outbox.glob('*-reply-*')), [])
    with mock.patch.dict('os.environ', {'FDB_KEEP_REPLIES': '1'}):
        replies.read_reply(self.state, request['ref'], 'We are unable to delete your data.')
    self.assertEqual([file.read_text(encoding='utf-8') for file in outbox.glob('*-reply-*')], ['We are unable to delete your data.'])
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People who end up complaining to a regulator, and anyone who wants to check how a reply was read.
