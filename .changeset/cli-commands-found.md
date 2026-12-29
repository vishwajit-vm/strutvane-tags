---
"@strutvane/tags": patch
---

`node strut tags:pivot <table>` no longer answers "Unknown command", so a table can be made taggable as the README says. The CLI only finds package commands through `strutvane.commands` in package.json, which was missing. The package now ships that module; the command boots the app it runs in and shuts it down afterwards. A test compares the commands with every one the README and the code name, so they can't drift apart again.
