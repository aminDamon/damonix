# Security policy

## Reporting a vulnerability
Please **do not open a public issue** for security problems. Report them privately through GitHub instead: on this repository, open the **Security** tab and choose **Report a vulnerability**.

Include the affected version, the steps to reproduce and the impact. You will get a reply as soon as possible, and a fix release for confirmed issues.

## Scope
Damonix runs agent CLIs on your machine and reads and writes your project files. Reports about these are especially welcome:
- path traversal or deny-list bypasses in `src/main/fs-guard.js`;
- an agent escaping its tool restrictions;
- IPC channels reachable without the expected checks.
