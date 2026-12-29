# 0007. Upstream handles the legal requirements

**Status:** accepted by the owner, 29 Dec 2026

**Decision.** Unlisted is an interface around upstream that makes it easier for non-technical people to enter and access the information that upstream uses. Upstream handles the legal and regulatory requirements of the process. The app adds none of its own, unless there is a critical flaw that needs resolving.

**Consequences.**

- The app shows upstream's laws, waiting times and regulators, and keeps no legal data of its own, such as a list of legal deadlines. Upstream's number of days is "we wait N days before a reminder", never a legal deadline (#141).
- The app helps people enter true information. Onboarding asks where the person lives now, and stops on a clear contradiction, because the letter states it. A guardian sees "This is my own request" before consenting (#140).
- Better letter wording is suggested to upstream, not written in the app. Nothing is sent to upstream without the owner's approval.
- China, Hong Kong, Macao and Taiwan are listed with an explanation, and no job is started, because upstream writes no ordinary letters there (#48).
- Everyone is told that a broker may send back a copy of what it holds. The app stores the text of such a message, never its attachments (#142). This is about what the app itself keeps, so it is the app's to decide.
- An agent that finds a legal gap in upstream records it in the findings. It asks the owner only if the flaw is critical.

**Alternatives considered.** Keeping legal deadlines per place in the app (they would have to be read again at every upgrade); no letters for children until upstream has a wording for guardians.
