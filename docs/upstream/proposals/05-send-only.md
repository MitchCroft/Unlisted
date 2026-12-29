# Send only the letters you name

## For the owner (not for sending)

- **Matters to Unlisted: highest.** Today review means approving the whole queue, and setting aside what you do not want with `skip`. With this, a person could approve letters one by one, and an answer could wait while first letters go.
- **Checked by reading** `tracker.py`, `commands.py`, `cli.py` and `mcp_server.py`. No command can do this today.
- **Not checked:** the change has not been written out or run.
- **Ask for the MCP field too.** Unlisted uses `fdb_send`, so the command alone would not help it.

## Draft

**Title:** Let send take the letters you name

**The problem**

`send` sends everything that waits. To send one letter, you must first take the others away with `skip`. For a first letter that throws the draft away and leaves the company out from then on, until `skip --undo`. For an answer it means the answer has to be written again.

There are good reasons to want just some of them:

- You have read three letters and not the other seventeen.
- A reminder is ready to go, but you want to think about an answer first.
- You want to try one letter before the rest.

`sent` and `skip` already take a reference, and `REF:LABEL` when several emails wait for one request. `send` does not.

**How to reproduce**

With a made-up profile and three letters waiting, try to send just the second one with `send`.

**The smallest change**

```
send --only req-1a2b3c4d req-5e6f7a8b:reminder
```

`send_queue` already limits a batch to named first letters, with `first_refs` for `optout-all`. The same idea for any waiting email:

```python
if only is not None:
    items = [i for i in items if i['ref'] in only or i['ref'] + ':' + i['label'] in only]
```

It would follow the rules that are there already:

- A reference with nothing waiting stops the run before anything goes: "Nothing is waiting to go for req-…. Nothing was sent."
- A bare reference with several emails waiting is refused, as `sent` and `skip` do through `records.follow_up`.
- `--limit` does not apply. It is 20 when it is not given, so naming 25 first letters would otherwise send 20 of them.
- The warning still holds first letters until it is answered. Naming one is not an answer.
- A company an assistant added still waits for the person to check its address.

The names pass from `cli.py` through `do_send`, `deliver` and `send_all` to `send_queue`. `fdb_send` could take them as `refs`, separated by commas, like `fdb_mark_sent`.

A test for it, in `tests/test_sending.py`:

```python
def test_only_the_named_letter_goes(self):
    self.person()
    made = tracker.prepare(self.state, 3)
    self.assertEqual([i['ref'] for i in tracker.send_queue(self.state, 20, only={made[1]['ref']})], [made[1]['ref']])
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

Anyone who reads letters before they go. It is also safer with an assistant: it can send exactly the ones the person agreed to.
