# Security policy

## Supported versions

Security fixes are applied to the latest release. Older releases are not maintained
unless a fix can be backported without changing behavior.

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub's private vulnerability
reporting:

<https://github.com/bunnyzr/querydeck/security/advisories/new>

Include the affected version or commit, the deployment method (archive, package,
container, or source), reproduction steps, and the impact you believe is possible. Remove
passwords, connection strings, tokens, and production data from logs and screenshots.

You will receive an acknowledgement through the advisory. Please allow time to confirm the
issue and prepare a release before disclosing it publicly.

## Scope

QueryDeck handles database credentials and executes user-supplied statements, so the
following are in scope:

- Authentication, session handling, CSRF, and authorization bypasses.
- Credential disclosure through the API, logs, exports, or error messages.
- SQL or command injection through connection settings, identifiers, filters, or row edits.
- Container or package misconfiguration that exposes data or privileges.

Issues in a connected database server, a reverse proxy, or a third-party driver are not
part of this project, but a report that shows how QueryDeck's handling makes them worse is
welcome.
