# 0020. A job connects only to the mail server addresses that the app has checked

**Status:** accepted, 31 Dec 2026 (#346). The owner approved the rule and asked for a trial of the last part.

**The problem.** People type in their mail servers. Somebody could type in a machine inside the operator's network and learn from the answer what is there. A check of the name alone is not enough, because a name can lead to another machine a moment later, and upstream looks it up again itself.

**Decision.** `MailServerCheck` (core) decides, and the launcher of the sandbox holds each job to what was decided.

1. **What counts as public is what is known to be.** `isPublicAddress` begins with the parts of IPv4 and IPv6 that have machines on the internet, and takes out what IANA has set apart. So a range that nobody uses yet is refused. An IPv4 address inside an IPv6 one counts only for NAT64, which a machine without IPv4 needs.
2. **The app looks the name up, and hands the addresses to the job.** They go to the launcher in a variable that it takes out of the environment before upstream runs.
3. **The launcher answers for that name.** It puts its own function in the place of `socket.getaddrinfo`, which gives the checked addresses and asks nobody. The name stays, so the certificate still has to fit it.
4. **The launcher watches every connection.** Python calls an audit hook before it connects, whatever connects, and a hook cannot be taken off again. It refuses every address that was not checked, at every port but 443, which upstream needs for its broker lists. A job with a mail server and without checked addresses reaches none. So a mistake in step 3, or a new way to look a name up in a later release, ends in "cannot connect" and not at another machine.

**The trial.** The pinned release sent a letter and read a reply while the name led to another machine by then, where a second server counted visits. It had none. Upstream sends with `smtplib`, reads with `imaplib`, and looks names up only through `socket`. A name that no name server knows works as well, and with a certificate for another name both are refused. These trials are tests now: `gateway/mail-servers-live-upstream.test.ts` and `sandbox/held-names.test.ts`. The app's own check of a mail server goes through the same launcher, so it needs nothing of its own.

**What it is not.** Steps 3 and 4 hold a program that does nothing unusual. They are no limit of the kernel: Landlock limits ports and not addresses. A release of upstream that sets out to get around them can still reach any machine at the ports of the job ([#379](https://github.com/MitchCroft/Unlisted/issues/379), point 13).

**The list of an admin** (1 January 2027, #460). An entry has a name, a port and a use, and allows nothing else.

- **Only the database has it.** `compose` takes the list with the other repositories, and the start of the server cannot be given another one. So nothing outside the app opens it.
- **The same rule goes for adding and for reading.** `checkAllowable` looks at what somebody types, and `readAllowable` looks at each row again. A row that could not have been added allows nothing, whoever wrote it.
- **No 80 and no 443.** Step 4 would otherwise keep a job with a mail server at 443 from every website, and its broker lists would get old without a word.
- **An entry has a number that is never used again.** The audit trail and the log have that number in place of the name, because a name says what is in somebody's network.
- **Taking one back needs the number of mailboxes that use it,** as the page showed it. If that has changed, nothing happens, and the page asks again with the new number. It is counted from the settings of all mailboxes, and nobody learns whose they are.

**What it costs.** A job keeps the addresses that it began with. If a provider moves its servers during a long send, the send stops with "cannot be reached", and the rest waits for the next one.

**Not chosen.**

- **To write the address in place of the name.** The certificate would no longer fit.
- **A list of hosts for the job alone.** That needs a view of the files of its own, which needs rights that the app does not have in every container.
- **A small relay in the app that the job connects to.** The app would pass on every connection, and any program on the computer could use the relay.
