# 0039. The daily round is one job after another, kept in the database, with one job for everybody at a time

**Status:** accepted, 2 Jan 2027 (#24, part 1). The owner approved the plan, and decided that reminders are also written for people who send by hand.

**The problem.** The app only did something when somebody pressed a button. So answers were found late, and reminders were never written in time. What it does by itself must not repeat anything after a crash, must not say "you have not answered" to a company that has, and must not make people wait.

**Decision.** A scheduler in the worker looks every 9 seconds whose round is due. A round is up to two jobs in the queue that is there already: a look for replies, and then the reminders, or once a week the reminders and letters to new companies. Nothing that it asks for can send. [The design](../../design.md#3-job-cycle) has the rules.

## Ways that were left out

| Way                                           | Why not                                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Upstream's `auto`                             | It looks, writes and sends in one run. Nobody could check anything in between, and a stop in the middle leaves no step to go on from |
| One new kind of job for a whole round         | It would hold the person for the whole time, and after a stop nobody would know which half was done                                  |
| Queue all rounds that are due at once         | Whoever presses a button would wait behind all of them, because people take turns by who waited longest                              |
| Work out the minute from the id of the person | The same for everybody who knows the id, and two people could never be moved apart. Drawn and stored, it is as easy to keep          |
| Keep the next time of a round as a moment     | It moves by an hour with summer time, and after a wrong clock it can be years away. Days and minutes on the wall do neither          |

## How it holds

- **The round and its job are saved in one step.** `person_schedule` says which job a round is at. A process that dies before that step has changed nothing. One that dies after it has asked for the job, and the next process goes on from there. A number that goes up with each change lets only one of two processes do it.
- **One job of the schedule is open at a time,** waiting or running, in the whole app. A unique index refuses the second one, as for the running job of a person. Two jobs can run at once, so one place is always free of rounds. The plan said "waits"; counting the running one too is stricter.
- **The runner refuses any other kind.** A job that nobody asked for has `origin` = `schedule`, and only the three kinds that look or write may have that. So whatever is stored, a round cannot send.
- **Whether reminders may be written is asked when their job starts,** and not when it is queued (`MayRemind`): the look got to its end, began less than 12 hours ago, and not after now. It does not count that somebody said they looked themselves. That is for the button, where a person decides.
- **`chase` is asked of upstream only when a reminder is due that is not kept back.** Upstream forgets that it wrote one that was set aside, and writes it again each time, with two more lines in the history. Once a day that would be hundreds in a year.
- **Everything that can change is read anew before each step:** rights, agreement, mailbox, place, letters in doubt, and whether the person is on hold.
- **The same failure is told once in a week.** The job that was not told of gets the time of the message that stands for it. So after a week the next one is told of again, and another reason at once.

## What it costs

- With one job at a time, 200 people whose mail servers each take a minute need more than three hours for a day's round.
- If the app is on only in the morning, before the minute of a person, their rounds come when a day was missed, so every second day.
- A clock that jumps ahead gives one extra look, and upstream can write a reminder early, because it goes by the same clock. Somebody checks it before it goes.
- If the same failure is over for some days and then comes back within the week, nobody is told of it again until the week is over.
