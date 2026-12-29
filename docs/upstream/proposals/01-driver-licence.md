# Read "driver licence" as an ID demand

## For the owner (not for sending)

- **Matters to Unlisted: medium.** This is the usual Australian and British wording. Today the person gets "unclear" where a refusal could be ready.
- **Checked:** entries `written-011` to `written-015` of [our reply corpus](../../../fixtures/reply-corpus/README.md) record what the pinned release answers. The two patterns were read in `replies.py` and `formcheck.py`.
- **Not checked:** the new pattern has not been run against upstream's tests.
- **Why first:** one line, plainly right, and a good way to start.

## Draft

**Title:** Read "driver licence" and "driving licence" as an ID demand

**The problem**

A reply that asks for a "driver's licence" is read as `wants_id`, and the refusal is written. The same reply without the "'s" is `unclear`, so nothing is written:

| Reply                                        | Read as    |
| -------------------------------------------- | ---------- |
| Please send a copy of your driver's licence. | `wants_id` |
| We need a copy of your driver licence.       | `unclear`  |
| Please send a copy of your driving licence.  | `unclear`  |
| Please send a copy of your driver license.   | `unclear`  |

"Driver licence" is the usual name in Australia, "driving licence" in the UK and Ireland, and "driver license" is what California and Texas print on the card.

The rule needs the "s": `driver\'?s licen[cs]e`. The form check in `formcheck.py` already takes "driver licence", because its "s" is optional.

**How to reproduce**

Save this as `reply.txt`, with the reference of a made-up request that is marked as sent, and run `reply reply.txt`:

```
Re: req-1a2b3c4d
Please send a copy of your driving licence.
```

**The smallest change**

In the `wants_id` line of `REPLY_RULES`, replace the driver's licence part with:

```python
driv(?:er\'?s?|ing) licen[cs]e
```

A test for it, in `tests/test_replies.py`:

```python
def test_a_driver_or_driving_licence_is_an_id_demand(self):
    for words in ("driver's licence", 'drivers license', 'driver licence', 'driver license', 'driving licence'):
        self.assertEqual(replies.classify('Please send a copy of your ' + words + '.'), 'wants_id', words)
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People in all of those places get the refusal written at once, whichever way the company spells it.
