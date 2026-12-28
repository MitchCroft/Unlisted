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

Three request states wait on the person; the rest wait on the broker. State names in code (`form`, `done`, `no_record`) are upstream's; the labels are what people see. Four newer upstream states (`suppressed`, `form_blocked`, `form_followup`, `id_wall`) are not placed yet.

```mermaid
stateDiagram-v2
  direction LR
  draft: Draft ready (draft)
  sent: Sent and waiting (sent, acknowledged)
  form: Form needed (form)
  answered: Answer drafted (answered)
  done: They say deleted (done)
  no_record: They hold nothing (no_record)
  refused: Refused twice (refused)
  complaint: Complaint steps (from chase)
  [*] --> draft
  draft --> sent: send
  sent --> done: they say it is done
  sent --> no_record: they say nothing is held
  sent --> form: wants form
  form --> sent: you submit
  sent --> answered: needs an answer
  answered --> refused
  refused --> complaint
```

Colour key used in the app: you act (draft, form, answered), waiting on the broker (sent), they say it is resolved (done, no_record), needs escalation (refused, complaint). A broker bounce with no form on file ends as `bounced`. Brokers that said done or nothing held are asked again after upstream's re-ask interval, so those two states are not permanent.
