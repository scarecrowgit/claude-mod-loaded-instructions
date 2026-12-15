# loaded-instructions

A Claude Code mod that shows what instructions your session is actually running with.

It opens a pane with your working directory as a tree and highlights every instruction file
and skill that is loaded into context:

- `●` a loaded `CLAUDE.md`, `AGENTS.md`, `CLAUDE.local.md` or `.claude/rules/*.md`, with its tier
  (managed, user, project, local, memory), its tokens, and `← @CLAUDE.md` when an `@` import brought it in
- `◐` a nested `CLAUDE.md` the engine loaded later, when Claude worked under its directory
- `◆` a loaded skill; skills under `.claude/skills/` sit in the tree, the ones from plugins,
  built-in and MCP are grouped by source below it
- `○` `◇` files and skills that are on disk but not in the context

A coloured bar on top splits the loaded tokens by tier. Files outside the workdir
(auto-memory, `~/.claude/CLAUDE.md`, `~/.claude/skills`) get a block of their own.

The disk walk goes three levels below the workdir and skips `node_modules`, `.git`, `dist`,
`.venv` and other build folders. Token counts are the engine's own `/context` estimates,
computed locally with no extra API requests.

## Install

At the prompt of a terminal session:

```
/plugin install loaded-instructions --marketplace scarecrowgit/claude-mod-loaded-instructions
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```bash
claude plugin install loaded-instructions --marketplace scarecrowgit/claude-mod-loaded-instructions
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins,
Add marketplace with `scarecrowgit/claude-mod-loaded-instructions`, then Add plugin.

## Use

- `/instructions` opens the full tree in a pane beside the chat. Nothing is written to the transcript.
- `/instructions mini` opens it as a small widget (desktop app), listing only what is loaded.
- On the desktop app the widget opens by itself when a session starts.
- In the pane, **Only loaded** hides what is not in the context and **Refresh** walks the disk again.

## License

MIT
