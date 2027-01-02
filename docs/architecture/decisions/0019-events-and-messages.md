# 0019. An event holds only references, and the message centre is no channel

**Status:** accepted, 31 Dec 2026 (#75).

**Decision.** When something happens to a person, `Events` stores one row in `event` and one row in `notification` for each account that is told, in one step. The message centre in the app reads these. Channels outside, such as ntfy, get a short sentence afterwards, and nothing waits for them.

**An event holds only references of requests,** such as `req-549c0580`, in lists with fixed names (`EVENT_REQUESTS`). The one for a failed job can also hold the reason, which is a word from a fixed list ([0023](0023-why-a-job-failed.md)). `checkEvent` refuses everything else before anything is stored. So no text of a letter or a reply, no name and no address can get into an event, whoever writes the code that raises it. The screen looks up the names of the person and the company when somebody reads the message, and that person is asked for the right to see them at that moment.

**Who is told.** The owner of the person, and every account that may manage them. A helper who may only look is not told. `AccessService` decides this when the event is raised, before each try to send it outside, and each time the message centre is read. If a share is taken back, all messages about the person are gone from that account at once. If it is given again, the old ones are back. A helper who may only look from now on keeps the messages from before. If something is added to one of them, they see it, but it does not become unread again for them. An account that is disabled gets nothing outside, which is also asked before each try. Its messages are kept all the same, and nobody can read them until an admin enables it again. So for whom a message is kept is the one question that leaves out whether the account is active (`AccessService.isMessageKeptFor`). Only `raise-events.ts` may ask it, and a test in `packages/repo-automation` keeps it so.

**One message for each person, kind and job** (decided by the owner). A unique index keeps this also when two processes say the same at the same moment. A later event of the same job adds its requests to the message, which becomes unread again and moves to the top. It gives no second message outside. So whoever raises events brings all those of a job at once, and may do it again after a crash: the same event twice changes nothing.

**Read and unread** (decided by the owner). Opening a message marks it as read. One message, or all at once, can be marked as read and as unread. "All" means those that were on the screen and older ones, not what came in the meantime, and not a message to which something was added since. So the list gives the place of its newest message, which is the id and the time, and "all" takes both back. With the id alone, a message that has moved to the top would take everything below it along. The next page begins at such a place too. A message that was read says nothing about the thing to do: that stays on the overview until it is done.

**Why the message centre is no channel.** The plan had it as a plug-in like ntfy. It has nothing in common with one: it has no settings, it cannot fail on its own, nobody may switch it off, and it needs the event itself, which a channel must not get. As part of the same step in the database, no message can be missing from it.

**What a channel gets.** One of a few fixed sentences with a number at most, how important it is, and a link with the random id of the message. The part that all channels share (`OutsideMessages`) decides who gets what, tries three times within a minute, stops a try after 10 seconds, and notes on the channel in one of seven fixed words what is wrong. A new channel is one class with a name, its fields, `prepare` and `send`. ntfy is the first one ([0036](0036-messages-through-ntfy.md)). The same tests run for each of them (`describeNotifyChannelContract`).

By default the kinds that are a warning or critical go outside, and the person can choose others for each channel. A reminder that is ready and a company that did not answer in time are warnings, as in the mock-ups that the owner approved.

**Something damaged hides nothing else.** A message, a channel or a share that cannot be read is left out and logged once with its table and column, without the value. All others are shown. A damaged message still counts as unread and can be marked as read.

**What it costs.**

- A message outside is lost if the app stops before it has gone. It is in the message centre all the same.
- If a server takes a message but answers too late, the next try sends it again.
- Messages stay until the person is deleted.

**Not chosen.**

- **A queue in the database for messages outside.** It would survive a restart, but a message about yesterday helps nobody, and the message centre has it.
- **A time window, such as 10 minutes, for messages of the same kind.** Several come together because a job made them, so the job is the natural group and needs no timer.
- **Storing the words of the message.** Better words would then only be there for new ones, and a name in them would stay after the share is taken back.
