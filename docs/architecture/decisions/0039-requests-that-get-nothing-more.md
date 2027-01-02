# 0039. A request for which the removal tool writes nothing more is closed, and the tool is asked which those are

**Status:** accepted, 2 Jan 2027 ([#216](https://github.com/MitchCroft/Unlisted/issues/216), [#285](https://github.com/MitchCroft/Unlisted/issues/285)). The owner chose what people see. This says how the app knows it.

**The problem.** The app listed letters, forms and reminders that upstream never sends: for a company that the person left out, one that upstream took off its list, and one that upstream has no checked way to reach. People were asked to check them, and waited for what never came.

**Decision.**

- Such a request is under “Closed”, with a note that says why, as long as it has no result. What the company said stays where it is. What upstream sends all the same, such as an answer to a company that was left out, stays under “Needs you”. An answer that never goes, to a company off the list, stays there too: the company asked for something, and somebody can still write to it. `whyNothingToDo` in `packages/core/src/requests/no-longer-handled.ts` decides, and the whole table is in [design.md](../../design.md#state-mapping).
- **Nobody loses the offer to complain.** A company without a checked way that stayed silent after its letter goes to “You can complain” at the same time as any other, with the note that nothing more goes. Where it asked for something and no answer went, the note says that too.
- **An unclear answer of such a company** can be given a meaning like any other ([0038](0038-what-a-person-says-that-an-answer-means.md)). The tool is not asked for its answer that declines, because that would not go (`whyNoAnswer`).
- **That a company is left out or off the list is in upstream's record.** The adapter reads it, and it is stored with the request (`request_view.no_longer_handled`).
- **That there is no checked way is not in the record.** Upstream works it out from its own data, and only its totals and its `list` command say it. So after each job that can change it, `ListNotCovered` asks. The totals say how many there are. Only when there are some does the adapter read the list, page by page, with numbers in place of the names of companies. The references go into a table of their own, `request_not_covered`, because the other tables are rebuilt from the record, and this is not in it.
- **Nobody decides any of this by hand, so nobody has to undo it.** When somebody moves back, or upstream learns of a way, the next job finds it, and the request is where it was.

**When the question fails.** The job ends as it did without it. What was known stays, and the log has one entry with JOB-07. An answer that is not exactly as expected, or does not have as many requests as the totals, counts as none: a request that is missed would go on asking somebody for a letter that never goes, and one that is there by mistake would hide one that does.

**Approving letters.** Upstream sends its whole queue, and it can find a way between the approval and the send. So the letters that do not go now are part of what is approved, and the server refuses an approval without them. The page lists them apart, says so in the last question too, and counts them with none that go. An approval is for one send: what does not go in it waits for another one.

**What it costs.**

- Each job that can change the record starts upstream once more, for less than a second, and once more for each 50 requests when there are some without a checked way.
- The list is a text for people. Another release can word it differently. Then the app knows no more than before, says so in the log, and a live test fails before such a release is used. Other words in the totals would read as “none”, without a word in the log: there only the live test notices it.
- Upstream does not say it of a request with an opt-out only. That one goes on waiting for a reminder that does not come.
- After an upgrade, requests have all this only after the next job of their person.

**Not chosen.**

- **Working out the coverage in the app.** It would be a second copy of upstream's rules and data, wrong after each update of them.
- **Calling upstream's own functions from a script.** They are no interface, and can change with any release.
- **Setting such letters aside.** Nobody asked for that, and they would not come back.
- **Keeping it in `request_view`.** A rebuild replaces those rows, also where no job ran, and would lose it.
