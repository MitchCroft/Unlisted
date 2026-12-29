# Print `list` as JSON

## For the owner (not for sending)

- **Matters to Unlisted: low.** It reads `state.json` directly, and `list` shows less: no due date, and the status in words. Leave this out if you want to ask for less.
- **Checked by reading** `do_list` and `tracker.listing`.
- **Not checked:** the change has not been run.

## Draft

**Title:** Let list print JSON, as status does

**The problem**

`status` prints JSON, but it gives only totals. `list` has the line for each request, but as columns made for reading. A script has to cut them apart by width, and the width changes with the content.

**How to reproduce**

With a made-up profile and two letters written, run `list` and try to get the reference and status of each request in a script.

**The smallest change**

`tracker.listing` already returns the rows, the page and the number of pages. Add the option:

```python
('--json', dict(action='store_true', help='print it as JSON, for a script')),
```

and in `do_list`, before the table is made:

```python
if as_json:
    return prompts.show(tracker.listing(state, text, page, hide))
```

`--hide`, `--page` and the search text work as they do now.

A test for it, in `tests/test_cli.py`:

```python
def test_list_prints_json_for_a_script(self):
    self.person()
    made = tracker.prepare(self.state, 2)
    storage.save(self.state)
    with contextlib.redirect_stdout(io.StringIO()) as shown:
        self.assertEqual(cli.main(['list', '--json']), 0)
    self.assertEqual({row['ref'] for row in json.loads(shown.getvalue())['rows']}, {r['ref'] for r in made})
```

I have not run this change, the test or the exact steps above yet. The text and the code were written with LLM support.

**Who it helps**

People who want their requests in a spreadsheet, a notification or a script of their own.
