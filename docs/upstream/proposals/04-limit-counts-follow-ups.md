# Count follow-ups in the send limit

## For the owner (not for sending)

- **Matters to Unlisted: medium.** You decided to send in small batches. A small limit does not give that today, so the app has to count the waiting follow-ups itself.
- **Checked:** the send-path tests in #114 (in review): `send --limit 1` with two answers and two first letters waiting sent three. The review of #114 confirmed that nothing else caps a run, and what a limit of 0 does.
- **Not checked:** the change. It also changes `auto --send` and `send --limit 0`; the draft says how.
- **Expect a discussion.** Letting follow-ups through may be on purpose, because they are part of a request that is already running.

## Draft

**Title:** Count follow-ups in the limit of send

**The problem**

`send --limit 1` can send any number of emails. The limit is applied to first letters only. Every waiting follow-up goes as well, and nothing else caps a run. `send --limit 0` sends all the follow-ups and no first letter.

The `limit` of `fdb_send` is described as "How many (default 20)", so an assistant that passes 1 to try one letter can send dozens.

It also matters for the providers' limits. The tool itself says that "a new account is often held to a few dozen an hour". A smaller `--limit` is the natural way to stay under that, and it does not help when follow-ups have piled up.

**How to reproduce**

With a made-up profile and a mail server on your own computer:

The mail server needs TLS, because the tool refuses to send without it, and a certificate for its own name that `FDB_MAIL_CA_FILE` points to.

1. Write four letters and send two of them.
2. Give each of the two a reply: `Please send a copy of your passport.` Two answers now wait beside two first letters.
3. Run `send --limit 1`. Three emails go: both answers and one first letter.

**The smallest change**

In `tracker.send_queue`, put follow-ups first as now, and apply the limit to the whole list:

```python
first = [i for i in items if i['label'] == 'request'] if first_letters else []
return sorted([i for i in items if i['label'] != 'request'] + first, key=refused)[:max(0, limit)]
```

What else changes:

- `auto --send` sends at most 20 emails a run, or `--limit` if that is higher. More follow-ups than that wait for the next run.
- `send --limit 0` sends nothing. Now it still sends follow-ups, although its message for 0 is "No email to send with this limit."
- **A message would go missing.** `send`, `auto --send` and `fdb_send` look for first letters in the limited list before they ask about them or say that they were held. If follow-ups fill the limit, that would no longer happen. They would need to look at the whole queue for this.
- `optout-all` is unchanged, because its limit is the number of letters in the batch.

If follow-ups should always go, the other way is to say so: "How many first letters; follow-ups always go too", in the help of `send` and in `fdb_send`.

A test for it, in `tests/test_sending.py`:

```python
def test_the_limit_counts_follow_ups_too_and_they_go_first(self):
    self.person()
    made = tracker.prepare(self.state, 4)
    for request in made[:2]:
        tracker.mark_sent(self.state, [request['ref']])
        replies.read_reply(self.state, request['ref'], 'Please send a copy of your passport.')
    self.assertEqual([i['label'] for i in tracker.send_queue(self.state, 1)], ['answer-wants_id'])
    self.assertEqual([i['label'] for i in tracker.send_queue(self.state, 3)], ['answer-wants_id', 'answer-wants_id', 'request'])
```

I have not run this change or the test yet. The text and the code were written with LLM support.

**Who it helps**

People with a new or limited mailbox, and anyone who wants to try one email first.
