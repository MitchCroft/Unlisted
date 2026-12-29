# Refuse records written by a newer version

## For the owner (not for sending)

- **Matters to Unlisted: medium.** It upgrades upstream often and must know when the records change shape. Today it can only find out by testing.
- **Checked by reading** `storage.load` and `storage.save`. Older records are known to load in the pinned release.
- **Not checked:** no case where an older version harms newer records was found or looked for. The draft says so.
- **Why last:** it guards against something that has not happened, so upstream has the least reason to want it.

## Draft

**Title:** Say so when the records were written by a newer version

**The problem**

`state.json` does not say which version of the records it holds. An older copy of the tool opens records from a newer one without a word, and saves them again.

That can happen to anyone with two copies, such as one from pip and one downloaded from the repository, or who goes back a version after a bad update.

I do not know of a case where it did harm, and I have not looked for one. But `storage.load` is careful never to take a damaged file for a fresh start, because that would write every letter again. A file that a newer version wrote differently deserves the same care, and the check only helps if it is there before it is needed.

**How to reproduce**

1. With a made-up profile, write letters with the newest release.
2. Run `status` with an older release on the same `FDB_HOME`. Nothing says that the records are newer.

**The smallest change**

A number that goes up only when an older version could misread the records, so almost never:

```python
RECORDS = 1  # raise it only when an older version would misread what this one writes
```

In `save`: `state['records'] = RECORDS`. In `load`, once the file is known to be a state:

```python
if state.get('records', 1) > RECORDS:
    raise errors.Oops('Your records were written by a newer version of this tool. Nothing was changed. Run "update" to see how to get it.')
```

Records without the number count as 1, so nobody has to do anything. Versions already released will not make the check.

A test for it, in `tests/test_safekeeping.py`:

```python
def test_records_from_a_newer_version_are_left_alone(self):
    self.person()
    storage.save(self.state)
    file = Path(self.folder.name, 'state.json')
    file.write_text(json.dumps(dict(json.loads(file.read_text(encoding='utf-8')), records=storage.RECORDS + 1)), encoding='utf-8')
    before = file.read_bytes()
    with self.assertRaises(errors.Oops):
        storage.load()
    self.assertEqual(file.read_bytes(), before)
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People with two copies of the tool, or who go back a version. It also lets you change the records later without worrying about old copies.
