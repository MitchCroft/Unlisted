# 0036. Messages through ntfy, and one checked way out for addresses that somebody typed

**Status:** accepted, 1 Jan 2027 (#76). The owner decided what a message says, that the topic is a secret, and that no server is filled in. The points under "Chosen while building" are new.

**Decision.** `NtfyChannel` in `packages/notify-ntfy` is the first channel outside the app. Who gets what, further tries and the note about a failure are in `OutsideMessages` and the same for every channel ([0019](0019-events-and-messages.md)).

**What goes out.** A fixed sentence with a number at most, the title "Unlisted", how much it matters, and `BASE_URL/messages/<random id>`. No name, no address, no company and no word of a letter. The link gives no access: whoever opens it has to sign in. Only what needs the person goes out, until they choose otherwise.

**The topic is a secret, like the token.** On an open server, whoever knows it can read along. So it is sealed, in no log and in no address of a request, and the app shows one that it has made up only once. ntfy takes the message as JSON at the address of the server, which keeps the topic out of the logs of proxies.

**No secret goes to another server.** The address is written down twice: in the settings, and in the sealed text beside the topic and the token. If the two differ, nothing is sent. To change a channel, a person enters all of it again, and `Channels.change` replaces everything in one step. A later change of `NTFY_SERVER` changes no channel that is there, so it sends nobody's topic anywhere either.

**One check for all.** What the sign-in service had for its connections ([0030](0030-signing-in-with-a-service.md)) is now `askOutside` in `packages/outbound`, and both use it: the name is looked up, all its addresses are checked, and the app connects to those and no others. It follows no redirect, wants a valid certificate, and limits the time and the size of an answer. Upstream connects to the mail servers itself, so `MailServerCheck` stays beside it. All of them ask `isPublicAddress`.

**A server at home** works only if the operator names it in `OUTBOUND_ALLOW`, with scheme, name and port, such as `https://ntfy.home.example` or `http://192.168.1.20:8080`. Each entry stands for itself. This is a setting of the server and no page, because whoever can write there can have the app ask something in the home network.

**Without encryption** nothing goes out, unless `OUTBOUND_ALLOW` has exactly that `http://` address. There is no switch of its own, because the entry says it already. As with the sign-in service, this is off by default, and a warning comes with each start (`MESSAGES-03`).

**What a person sees of a failure** is one of the seven words of 0019. An address that is not allowed looks the same as a name that nobody knows, so that nobody can find out through the app which names there are in the network of the operator. The log has the code, such as `ADDRESS_NOT_ALLOWED`, without the address (`MESSAGES-01`).

**Chosen while building:**

- **The title "Unlisted".** Without a title, the app of ntfy shows the topic there, also on a lock screen. So whoever looks at the phone sees that its owner uses Unlisted.
- **A username and a password** work in place of a token, because the design names both. They are sealed too.
- **`NTFY_SERVER`** is a setting of the server, and there is no page for it. Channels that exist keep their address.
- **An answer counts only if it is one of ntfy.** A page to sign in to a hotel network also answers with 200.

**On the page** (added with #22, 2 Jan 2027).

- **The answer of the server about a channel** has its server, what goes there, whether it is on, and the last failure to the minute. Whether there is a token is not said either: nobody can tell without opening the sealed text, which only a job may do.
- **A test message that fails always takes ten seconds,** and its failure is stored and shown only then. Otherwise a quick "not reached" and a slow one would tell which names and machines there are in the network of the operator. One that arrives is answered at once. When the app stops, an open test gets the five seconds that every open request gets, and then ends and shows nothing.
- **What came of a message counts only for what it was sent with.** If another address, topic or token was entered while it was on its way, nothing is stored about it, and a test says that the channel was changed. The app compares what it opened for the message with what is there afterwards. In the same tab nobody can change or remove a channel while its test is on.
- **Limits.** An account has at most five channels, and five test messages an hour. One to a channel that is not there counts too.
- **The test message goes through the `OutsideMessages` that is running,** so what it finds out also counts for the log, which has one entry for each failure.
- **Each channel that is added, changed, switched on or off, or removed is in the audit trail** of the account (#603), under “Your sign-ins”. The entry does not say which channel it was. Which messages go there and a test message leave none.
- **The menu asks for the number of unread messages when a page is opened,** and never by itself: that would keep somebody signed in who is not there.

**What it costs.**

- Whoever runs the ntfy server can read the messages, and sees when something happens.
- Another address at home needs a change of the settings and a restart.
- `FakeNtfyServer` is made from ntfy's documentation. Nothing here was tried with a real server yet.

**Not chosen.**

- **A list of allowed servers in the app,** as for mail servers. The plan has a setting, and it can become a page later.
- **Keeping the token when only the address changes.** Somebody who gets into an open session could then have it sent to a server of their own.
