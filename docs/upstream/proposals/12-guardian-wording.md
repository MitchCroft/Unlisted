# Let a parent or guardian write for their child

## For the owner (not for sending)

- **Matters to Unlisted: medium.** A parent asking for a child is a main use of the app. Today every letter says that the child wrote it. Until upstream has such a wording, the app shows the guardian that sentence before they agree ([#140](https://github.com/MitchCroft/Unlisted/issues/140)).
- **Checked by running:** the change below, on a copy of the pinned release with no network. Upstream's own 605 tests still pass, and so does the test in the draft. No letter was sent.
- **Not checked:** the question in `setup` and the field in `fdb_setup`, which are described but not written, and `basedpyright`.
- **Not known: whether each law lets a parent ask in this way,** or what proof a broker may want. That is for upstream to judge. The draft asks, and claims nothing.
- **Privacy:** the guardian's name goes to every broker too. It is one more name than today, so it must be the person's choice.
- **Replies:** three made-up replies that ask for proof of being the parent, or of authority, were all read as `unclear`. So the person would read them, and no wrong answer would be written.

## Draft

**Title:** Let a parent or guardian write for their child

**The problem**

Every ordinary English letter opens with:

> I am Avery Exampleton. This is my own request about my own personal information.

When a parent sets this up for a child, that is not true. The parent writes, from a mailbox the parent reads, and the letter is signed with the child's name. There is no way to say so.

**How to reproduce**

Run `setup` with a made-up child's name and a parent's email address, then `letters`. The letter says that the child makes the request.

**The smallest change**

One optional detail, the name of the parent or legal guardian who writes. Without it, every letter stays as it is. With it, the letter opens with:

> I am Robin Exampleton, the parent or legal guardian of Avery Exampleton. I make this request for Avery Exampleton, about their personal information. From here on, "I", "me" and "my" mean Avery Exampleton.

It is signed "Robin Exampleton, for Avery Exampleton". The last sentence of the opening means that no law's paragraph has to change.

In `templates.py`:

```python
def opening(profile: Profile) -> str:
    name, guardian = profile['name'], profile.get('guardian')
    if not guardian:
        return 'I am ' + name + '. This is my own request about my own personal information.'
    return ('I am ' + guardian + ', the parent or legal guardian of ' + name + '. I make this request for ' + name + ', about their personal information. '
            'From here on, "I", "me" and "my" mean ' + name + '.')


def signed(profile: Profile) -> str:
    return profile['guardian'] + ', for ' + profile['name'] if profile.get('guardian') else profile['name']
```

- `first_letter` uses `opening`. It and the letters that follow it (reminder, answers, follow-ups and final notice) use `signed` for the name at the end.
- `person.set_profile` takes `guardian=''`, saves it only when given, and refuses a name with no letters in it or the same name as the person's.
- `setup` asks for it as an optional question, and `fdb_setup` takes it as an optional field. Only the person can say that they are the parent or guardian, so an assistant must ask and never guess.
- The German letter was reviewed word for word, so with a guardian the English one is used until a German speaker has written this part.
- The special letters for mainland China, Hong Kong, Macao and Taiwan do not use it yet. `setup` would say so, as it does for a domain only you use.

A test for it, in `tests/test_letters.py`:

```python
def test_a_guardian_says_so_and_signs_for_the_child(self):
    person.set_profile(self.state, 'Avery Exampleton', 'avery@example.com', '', '', 'USA', 'colorado', guardian='Robin Exampleton')
    roster.add_broker(self.state, 'Example Broker', 'privacy@broker.example.com')
    body = tracker.prepare(self.state)[0]['body']
    self.assertIn('I am Robin Exampleton, the parent or legal guardian of Avery Exampleton.', body)
    self.assertNotIn('my own request', body)
    self.assertIn('Full legal name: Avery Exampleton', body)
    self.assertTrue(body.endswith('Robin Exampleton, for Avery Exampleton'))
```

**A question first:** is this wording right for every place you cover, or do some laws need something else from a parent? If you would rather not support it, a line in the README saying that the letters are only for your own details would help too.

I have run the two functions and the test against 1.0.0.post202612281558, and your test suite passes with them. The question in `setup` and the field in `fdb_setup` are not written yet. The text and the code were written with LLM support.

**Who it helps**

Parents and legal guardians, who can then ask for a child without a letter that says something untrue.
