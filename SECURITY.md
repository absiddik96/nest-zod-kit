# Security policy

## Supported versions

Security fixes are released for the latest minor version only. While the package is `0.x`, upgrade to the latest `0.x` release to get fixes.

| Version            | Supported |
| ------------------ | --------- |
| latest `0.x` minor | yes       |
| older `0.x` minors | no        |

## Reporting a vulnerability

Please **do not** open a public issue, discussion or pull request for a security problem.

Report it privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**.

> **Maintainers:** private vulnerability reporting is off by default. Turn it on before the first release under the repository's **Settings → Code security → Private vulnerability reporting**, or the button above does not exist.

Include what you can of:

- the affected version(s),
- a minimal DTO, input or request that shows the problem,
- the impact you expect (for example: input that bypasses validation, an unknown key that is accepted, a response key that is not stripped, a denial of service).

You can expect a first answer within 7 days. Once a fix is released, the advisory is published with credit to you, unless you prefer otherwise.

## Scope

In scope: anything that lets input reach a handler unvalidated or differently validated than its DTO says, leaks undeclared response keys through `@Returns`, echoes input values in errors or logs, or makes validation unreasonably slow or memory-hungry for bounded input. (Nest's own 400 for a body that is not valid JSON is out of scope: see the recipe in [docs/nest-integration.md](docs/nest-integration.md#malformed-bodies).)

Out of scope: vulnerabilities in peer dependencies (zod, NestJS) themselves; report those to their projects.
