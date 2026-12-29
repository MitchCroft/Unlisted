# Security policy

Unlisted handles personal details (names, addresses, phone numbers, mailbox credentials and the replies from data brokers), so security reports are taken seriously.

## Reporting a problem

Please report vulnerabilities privately, using GitHub's "Report a vulnerability" button on the repository's Security tab. Do not open a public issue, and do not include real personal data, real credentials or real mail in a report. Synthetic examples (`example.org` addresses) are enough.

## What is in scope

- One user being able to read or change another user's people, jobs, credentials, replies or events.
- Credentials or personal data appearing in logs, job records, person folders, images or release assets.
- Authentication, session or OIDC weaknesses.
- Anything that lets the app send mail the person did not approve, or contact real brokers from tests.

Problems inside the upstream tool itself should be reported to the upstream project; tell us as well if Unlisted's use of it makes the effect worse.

## Supported versions

Only the latest release receives security fixes while the project is on `0.x`.
