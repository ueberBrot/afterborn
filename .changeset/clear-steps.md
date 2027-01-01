---
"@ueberbrot/afterborn": minor
---

Let a coding agent commit an update that it planned in the same session with `afterborn mcp --allow-apply`. The option is off by default. In a terminal, `afterborn update` now asks if you want to start an update that has conflicts. Errors name the path or option to correct, summaries use short version names, and `plan --save` replaces an older plan of the same project. Afterborn warns you if an update changes your Git hooks or if a local template has uncommitted changes.
