# Set up from a file

## For the owner (not for sending)

- **Matters to Unlisted: medium.** It would replace the small helper the design plans for `alias_domain` and `own_domain`.
- **Checked by reading** `do_setup`, `person.set_profile` and the `fdb_setup` code.
- **Not checked:** the change has not been run. Feeding answers to `setup` through a pipe should work today, from reading the code, but was not tried.
- **Do not ask for this in `fdb_setup`.** Upstream refuses to let an assistant set either domain, on purpose, with good reasons in the code. The draft leaves that alone.
- **Mail settings are left out.** Unlisted passes them in the environment.

## Draft

**Title:** Let setup read the details from a file

**The problem**

`setup` asks its questions one at a time. A script can only pipe in the answers in the right order, and the order changes when a question is added, as with the one about a domain only you use. An answer then lands on the wrong question.

`fdb_setup` takes the details by name, but it rightly refuses `alias_domain` and `own_domain`, because only the person may choose those.

So there is no dependable way to set up a second computer or a second person's folder, or to start again after losing one.

**How to reproduce**

Try to set up a made-up person with a catch-all domain from a script, without counting the questions.

**The smallest change**

```
setup --from details.json
```

```json
{
  "name": "Avery Exampleton",
  "email": "avery@example.org",
  "country": "Australia",
  "place": "australia",
  "alias_domain": "optout.example.com"
}
```

A file, rather than options such as `--name`, keeps the details out of the shell history and the process list.

```python
def do_setup_file(state: State, file: str) -> None:
    given = json.loads(Path(file).read_text(encoding='utf-8'))
    fields = ('name', 'email', 'city', 'region', 'country', 'place', 'email2', 'reply_only', 'alias_domain', 'own_domain')
    unknown = [key for key in given if key not in fields]
    if unknown:
        raise errors.Oops('Not a detail setup knows: ' + ', '.join(unknown) + '. Nothing was saved.')
    if not isinstance(given.get('reply_only', False), bool):
        raise errors.Oops('reply_only must be true or false, without quotes. Nothing was saved.')
    person.set_profile(state, **{**dict.fromkeys(fields, ''), **given})
    tracker.redraft(state)
```

- In `cli.py` the option needs `dest='file'`, because `from` is a Python keyword.
- `person.set_profile` makes the checks it makes today, and its messages already say what is wrong.
- `reply_only` is refused unless it is `true` or `false`. `set_profile` takes anything else as off, so a "yes" would be lost without a word, and letters would give brokers the address the person wanted kept out.
- A detail that is left out is saved as empty, so the file always describes the whole profile.
- A file that is not a JSON object needs a plain message of its own.
- `fdb_setup` stays as it is.

A test for it, in `tests/test_profile.py`:

```python
def test_setup_reads_the_details_from_a_file(self):
    file = Path(self.folder.name, 'details.json')
    file.write_text(json.dumps({'name': 'Avery Exampleton', 'email': 'avery@example.org', 'place': 'australia', 'alias_domain': 'optout.example.com'}), encoding='utf-8')
    with contextlib.redirect_stdout(io.StringIO()):
        self.assertEqual(cli.main(['setup', '--from', str(file)]), 0)
    self.assertEqual(storage.load()['profile']['alias_domain'], 'optout.example.com')
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People who set up more than one computer or family member, or who keep their set-up in a script.
