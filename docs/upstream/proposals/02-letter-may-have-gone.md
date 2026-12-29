# Say when a letter may have gone out twice

## For the owner (not for sending)

- **Matters to Unlisted: high.** You decided that the app never resends by itself after a failed send, and warns that one letter may arrive twice. This would give upstream's own users the same warning, and name the letter.
- **Checked:** reproduced with the pinned release and a fake mail server. See the send-path tests in #114 (in review) and `packages/upstream-adapter/src/mcp/live-upstream.test.ts`. The code was read too.
- **Not checked:** the change below. It does not prevent the second copy; it only stops the wrong promise. Preventing it would need a record of each letter before it goes, which is a larger change.
- **SMTP only.** For Gmail and Microsoft sign-in, upstream already says to check your sent mail before retrying. That is a good argument for this.

## Draft

**Title:** Say which letter may have gone out when the connection is lost

**The problem**

If the connection drops after the mail server has taken a letter, but before its "250 OK" arrives, the letter has gone and the tool does not know. It stays a draft, and the next `send` sends it again.

If an earlier letter in that run was recorded, the message says the opposite: "1 sent and recorded, then it stopped: … Run "send" again for the rest; nothing will be sent twice."

If it happens on the first letter of a run, the message is only "That did not work: Connection unexpectedly closed", with no hint that a letter may be out.

If it happens right after a refused letter, the message quotes the refusal and says "nothing after it was tried", although the next letter may have gone.

The 60-second timeout does the same with a slow server that has already taken the letter.

With Graph or Gmail sign-in, `mailapi.py` already says "Check your connection and any sent mail before retrying." SMTP has nothing like it.

**How to reproduce**

The mail server needs TLS, because the tool refuses to send without it, and a certificate for its own name that `FDB_MAIL_CA_FILE` points to.

1. Use a made-up profile with two letters waiting, and a mail server on your own computer.
2. Let the server take both letters. After the second one's text, close the connection instead of answering 250.
3. Run `send`. It says that nothing will be sent twice.
4. Let the server answer normally and run `send` again. The second letter arrives a second time.

**The smallest change**

No server can say afterwards whether it took the letter, so the tool can only be honest about it. In `tracker.send_all`, remember which letter is with the server:

```python
trying = ''

def one_by_one(waiting):  # the letter the mail server has been given and not answered for
    nonlocal trying
    for item in waiting:
        trying = item['ref'] + (':' + item['label']) * (item['label'] != 'request')
        yield item
        trying = ''
```

Pass `one_by_one(items)` to `outbound.smtp_send`. Then, in the last `except`, when `trying` is set and the problem is `smtplib.SMTPServerDisconnected` (a refusal is an answer, so it is not in doubt):

```python
unsure = (trying + ' may have gone out: the connection was lost before your mail server answered. If you can see that it went, run "sent '
          + trying + '" before you run "send" again. Not every provider keeps a copy in Sent, so not finding one proves nothing. '
          'If you do nothing, "send" sends it again.')
```

`trying` is set before the pause between letters and before the letter is handed over, so the message also appears when the connection drops before the letter went. That errs on the safe side, and "may" is still true.

Show that instead of "nothing will be sent twice", also when no letter was recorded before it. The message for a server that hangs up after a refusal is written in `smtp_send`, and would need the same sentence about the next letter. The docstrings of `send_all` and `smtp_send` make the same promise and would need the same exception.

A test for it, beside `test_a_connection_lost_half_way_never_causes_a_second_copy`:

```python
def test_a_connection_lost_before_the_answer_names_the_letter_that_may_have_gone(self):
    self.person()
    tracker.prepare(self.state, 3)
    waiting = [item['ref'] for item in tracker.send_queue(self.state, 20)]
    for before in (0, 1):
        seen, server, no_wait = self.mail_server(fail_after=before)
        with server, no_wait, mock.patch.dict(os.environ, {'FDB_SMTP_HOST': 'mail.example.com'}), self.assertRaises(errors.Oops) as caught:
            tracker.send_all(self.state, 20, 'x')
        self.assertIn(waiting[before] + ' may have gone out', str(caught.exception))
        self.assertNotIn('nothing will be sent twice', str(caught.exception))
```

I have not run this change or the test yet. The text and the code were written with LLM support.

**Who it helps**

Anyone on a weak connection or a slow mail server. They learn that a company may get a second copy, and which letter it is. If they can see that it went, they can stop the copy.
