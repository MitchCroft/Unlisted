# Keep asking until the warning is answered

## For the owner (not for sending)

- **Matters to Unlisted: high.** After one sent letter, upstream holds nothing back, so only the app's own record protects the person. The app must keep its own check even if this is merged.
- **Checked:** the send-path tests in #114 (in review) show that one sent letter is enough, although no answer is stored. The review of #114 confirmed the same for a submitted form, and found nothing that brings the question back, not even changing the profile to another person. That marking a letter as sent by hand has the same effect was read in the code, and upstream's own test relies on it.
- **Not checked:** the change. Some upstream tests mark a letter as sent and then send more, so they may need the answer added.
- **Expect a discussion.** The rule was made on purpose, for people who used the tool before the warning existed. The draft keeps that.

## Draft

**Title:** Hold new first letters until the warning is really answered

**The problem**

The README says a scheduled `auto --send` "holds new first letters until you have answered" the warning about companies that may not have you yet.

In fact one request with a sent date, outside a regional batch, counts as the answer, in `needs_letters_warning`. So these also count, though nobody was asked or the person said no:

- one letter sent by hand from the send page and recorded with `sent`
- a form you submitted yourself and recorded with `sent`, although no letter has gone
- a reply read for a letter that was still down as not sent, which records it as sent

After that, every other first letter goes without the question, and nothing brings it back. Someone who answers "N" to `send`, then picks one company and writes to it by hand, has the next scheduled run write to the rest.

The docstring gives the reason: someone who sent a letter before the warning existed has already made that choice. That is fair, but the code does not check when the letter went.

**How to reproduce**

With a made-up profile and no answer saved. The letters are addressed to real companies, so point `FDB_SMTP_HOST` at a mail server on your own computer and turn the network off:

1. Run `auto`. It writes the letters and asks nothing.
2. Run `sent req-…` with the reference of one of them.
3. Set `FDB_SMTP_PASS` to a made-up password and run `auto --send`. The other letters go, up to 20.

`letters_warning_accepted` is still not in `state.json`.

**The smallest change**

Count only letters from before the warning existed, as the docstring says:

```python
WARNING_SINCE = ...  # the day the warning came in, in epoch seconds
```

and in `needs_letters_warning`, add `request['sent_at'] < WARNING_SINCE` to the condition.

A saved yes works as before. People who never answered are asked once more, at the next `send`. A scheduled run holds their new letters until then, and already says so. Follow-ups still go.

A test for it, in `tests/test_warning.py`:

```python
def test_a_letter_sent_by_hand_is_not_an_answer(self):
    self.person()
    first = tracker.prepare(self.state, 2)[0]
    tracker.mark_sent(self.state, [first['ref']])
    self.assertTrue(tracker.needs_letters_warning(self.state))
```

`test_an_existing_user_with_a_sent_letter_is_not_asked_again` would then give its letter a date before the warning.

**Who it helps**

People who start with one or two letters by hand to see how it goes. They keep the choice the warning promises them.
