# Answer the warning without a terminal

## For the owner (not for sending)

- **Matters to Unlisted: low.** It uses `fdb_send`, which already takes the answer. Leave this out if you want to ask for less.
- **Checked:** the send-path tests in #114 (in review) show `letters` waiting for an answer that never comes, and holding the lock while it waits.
- **Not checked:** the change has not been run.
- **Send it only as a follow-up to number 3,** if at all. If 3 is accepted, `letters` asks more people again, and an unattended one would wait. Number 3 is a private report, so keep its details out of this one until upstream has dealt with it.

## Draft

**Title:** Let letters and send take the answer to the warning as an option

**The problem**

`letters` asks "Write to them anyway? (y/N)" even when nobody is at a terminal. If its input stays open, as in some schedulers and containers, it waits for ever. It holds the lock all that time, so every other run stops with "Another run of this tool is still working".

`send` handles this better: it sees that nobody can answer, holds the first letters and says so. But it cannot take the answer without a terminal. `letters` can, but only as a "y" piped into it, which is easy to miss and depends on what it asks first. `fdb_send` and `fdb_write_letters` have `accept_warning` for this.

**How to reproduce**

With a made-up profile, a broker list and no answer saved:

```
sleep 1000 | python fuck_data_brokers.py letters --limit 1
```

It prints the warning and waits. In a second window, `status` gives up after 10 seconds.

**The smallest change**

Give both commands the option that MCP has:

```
letters --accept-warning
```

```python
('--accept-warning', dict(action='store_true', help='you agree to write to companies that may not have you yet; it is remembered')),
```

In `do_letters` and `do_send`, before anything is asked:

```python
if accept_warning:
    tracker.accept_letters_warning(state)
```

I left the question itself as it is, because a "y" piped into `letters` works today, and some people may rely on it.

A test for it, in `tests/test_warning.py`:

```python
def test_the_answer_can_be_given_as_an_option(self):
    self.person()
    storage.save(self.state)
    with mock.patch('builtins.input', side_effect=AssertionError('not asked')), contextlib.redirect_stdout(io.StringIO()):
        self.assertEqual(cli.main(['letters', '--limit', '1', '--accept-warning']), 0)
    self.assertTrue(storage.load()['letters_warning_accepted'])
    self.assertEqual(len(storage.load()['requests']), 1)
```

I have not run this change or the test yet. The text and the code were written with LLM support.

**Who it helps**

People who run the tool on a server or in a container. The choice is still theirs, and it is written down in their script.
