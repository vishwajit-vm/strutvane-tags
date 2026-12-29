---
"@strutvane/tags": patch
---

`install:tags` now reads `config/tenancy.ts` as create-strutvane writes it for a teams app (`"enabled": true`, quoted keys), as well as plain keys, ignoring comments. Before, it said "Tenancy is off" and wrote a tags table without a tenant column. When the setting can't be read as a plain `true` or `false`, the install stops and asks for `--tenancy` or `--no-tenancy` instead of guessing. Running the install again (for example with `--tenancy`, as it advised) no longer keeps a migration that disagrees with the tenancy setting and reports "0 file(s) changed": it stops before changing anything and says how to fix it, including how to roll the migration back when it has already run.
