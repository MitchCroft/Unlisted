# 0003. Conform to upstream, behind one adapter

**Status:** accepted, 29 Dec 2026

**Decision.** The app conforms to how upstream works. Where upstream cannot do something, the app works within that rather than around it, including through upstream's MCP server. Upstream is installed unmodified from PyPI at one exact post-release version and runs only as a short-lived subprocess per job with a scrubbed environment and the person's own folder as `FDB_HOME`. One module (`packages/upstream-adapter`) knows its command line, environment variables and `state.json` shape.

**Consequences.**

- Review before sending is approve-all-queued, because upstream sends its whole queue. `send --only` is an upstream contribution to propose, not a dependency.
- The adapter uses the MCP server for actions and reads `state.json` for per-request detail, plus a small pinned helper for settings the MCP server refuses (`alias_domain`, `own_domain`, OAuth mail options).
- The app owns the first-letter consent UI and passes `accept_warning` on.
- Upgrades are classified as data-only or code by diffing the package; code upgrades need human review. See [../../upstream/versioning.md](../../upstream/versioning.md).

**Alternatives considered.** Forking or vendoring upstream (loses clean updates); importing it as a library (it reads its home folder from the process environment on every call, so users could collide in one process).
