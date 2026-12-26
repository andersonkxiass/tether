# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately on GitHub: **Security** tab, then
**[Report a vulnerability](https://github.com/andersonkxiass/tether/security/advisories/new)**.

Say what an attacker can do, and give the smallest context repo or command that shows it. Do not
include real secrets or private code. tether is a preview kept by one person, so there is no promised
response time. You will be credited in the advisory unless you ask not to be.

## Supported versions

Only the latest release and `main` get fixes. While tether is at 0.x, a fix ships in a new release, not in
older ones.

## What tether trusts

**Rule files run code.** A rule's verifier, its preconditions and `clone_setup` are shell commands that
run with your user's permissions, and a verifier may load the code it checks. There is no sandbox. Run
tether only on context and code repos you trust, and give CI jobs that run it on outside pull requests
no secrets.

So this is expected, not a vulnerability: a rule, verifier or config you chose to run does something
harmful.

These are vulnerabilities:

- text that is only data (a title, a file name in a checked repo, a git ref, verifier output) runs as a command
- `check --context-ref` uses a rule, verifier, baseline or config from the working tree instead of the ref
- `guard` misses a change that the README says it reports
- `gaps` changes the original repo instead of its scratch clone, or tether writes outside the files it
  says it writes
- a verifier that failed or could not run is reported as a pass

Known limits, such as file paths that `guard` cannot find, are in
[Protecting the judge](README.md#protecting-the-judge).
