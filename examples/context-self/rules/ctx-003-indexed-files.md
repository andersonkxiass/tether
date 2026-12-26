---
id: CTX-003
title: Every memory file is listed in the memory index
owner: context-maintainers
status: active
scope: [context]
verifier:
  kind: command
  run: node verifiers/indexed-files.mjs {target}
  paths: memory/INDEX.md
fixtures:
  violating:
    - fixtures/ctx-003/violating-unlisted
    - fixtures/ctx-003/violating-dead-link
  conforming: fixtures/ctx-003/conforming
---
Agents load the index, not the folder: a file that is not listed is never read. Give the verifier
more index files in `paths` to cover other folders.
