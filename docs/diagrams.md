# Diagrams

The two diagrams from [design.md](design.md), as text so they render anywhere and survive in version control.

## Architecture

Upstream runs only as a per-person subprocess behind one adapter. The web app never runs upstream. It writes a job to the database, the worker picks it up, and the adapter runs upstream in that person's folder. The web app and the worker share state only through the database.

```mermaid
flowchart TD
  users["People and admins"] --> proxy["Reverse proxy: terminates TLS, the only way in"]
  proxy --> web
  subgraph container["App container: one image, non-root user"]
    web["Web app<br/>Onboarding, review, dashboard<br/>Access check on every call<br/>Auth plug-ins: local, OIDC"]
    worker["Worker<br/>Job queue and scheduler<br/>One job per person at a time<br/>Notify plug-ins: in-app, ntfy"]
    adapter["Adapter<br/>Only code that knows upstream<br/>Builds each job's environment<br/>Mail plug-ins: SMTP/IMAP"]
    upstream["Upstream tool (pinned)<br/>One subprocess per job<br/>Clean environment, own folder"]
    worker --> adapter --> upstream
  end
  subgraph volume["Data volume"]
    db[("App database: SQLite or Postgres<br/>Accounts, logins, people, jobs, events<br/>Encrypted secrets and request read model")]
    folders[("People folders<br/>One private folder per person<br/>state.json and letter drafts")]
  end
  web --> db
  worker --> db
  upstream --> folders
```

## Request lifecycle

State names in brackets are upstream's; the labels are what people see. The full table, with the note that each waiting request carries, is in [design.md](design.md#state-mapping).

```mermaid
stateDiagram-v2
  direction LR
  draft: Draft ready (draft)
  sent: Sent and waiting, or Form submitted and waiting (sent, acknowledged)
  form: Form needed (form)
  answered: Answer drafted (answered)
  reminder: Reminder ready (a reminder waits in the mail queue)
  done: They say deleted, or They say it is done (done, own phone company)
  no_record: They say they hold nothing (no_record)
  refused: Refused twice (refused)
  form_blocked: Form problem, try again or find a different way (form_blocked)
  form_followup: Answer drafted (form_followup)
  opted_out: They say you are opted out. Deletion not confirmed (suppressed, asked by letter)
  opted_out_form: They say you are opted out. Deletion not confirmed (suppressed, asked by form)
  opt_out_done: They say you are opted out (suppressed, own phone company)
  id_wall: Their only form demands ID (id_wall)
  no_result: No result after the reminder, or No result, and no reminder went
  complaint: Complaint steps (from chase)
  nothing_more: Left out, No longer on the list of companies, or No checked way to reach them
  [*] --> draft
  draft --> sent: send
  sent --> done: they say it is done
  sent --> no_record: they say nothing is held
  sent --> form: wants form
  form --> sent: you submit
  sent --> answered: needs an answer
  answered --> sent: answer goes, or is set aside
  answered --> refused: they refuse again
  refused --> complaint
  sent --> opted_out: they report an opt-out
  sent --> opted_out_form: they report an opt-out
  opted_out --> done: they say it is done
  sent --> opt_out_done: opt-out, which was all that was asked
  form --> form_blocked: form fails or asks too much, no email thread
  form_blocked --> form: try again
  form --> form_followup: form fails or asks too much, email thread exists
  form_followup --> sent: follow-up goes
  form --> id_wall: demands ID, no email address
  id_wall --> complaint
  sent --> reminder: waiting time is over
  reminder --> sent: reminder goes
  sent --> no_result: 14 days after the one reminder went or could not go, where there is a regulator and not every letter only counts as sent
  no_result --> complaint
  draft --> nothing_more: the removal tool sends it nothing more
  form --> nothing_more: left out, off its list, or no checked way
  sent --> nothing_more: no checked way
  nothing_more --> sent: the reason is gone
```

Colour key used in the app: “Needs you” (draft, form, answered, form_blocked, form_followup, reminder), “Waiting for them” (sent, opted_out), “They say resolved” (done, no_record, opted_out_form, opt_out_done), “You can complain” (refused, id_wall, no_result, complaint), “Closed” (nothing_more). A request that leaves nothing_more is again where it was, which is not always sent. A broker bounce with no form on file ends as `bounced`. Brokers that said done or nothing held are asked again after upstream's re-ask interval, so those two states are not permanent. An `answered` request whose answer has gone, or was set aside, waits on the broker like a sent one, although upstream still calls it `answered`. The two states about the reminder are the app's own: upstream leaves such a request as it was (`sent`, `acknowledged`, `answered` or `suppressed`). A reminder that autopilot will send does not need the person, so the request stays with the broker.
