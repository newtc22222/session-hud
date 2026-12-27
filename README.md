# session-hud

A Claude Code mod: `/hud` opens a pane that shows, for the session you're in:

- **Usage**: context window, 5-hour and weekly limits (with reset time), cost; a refresh button, and the limits come back when you reopen Claude Code
- **Tokens**: input/output, cache read/write and hit rate, share per model
- **Tools**: tool calls by name
- **Configuration**: buttons to switch model (every model your `/model` configuration offers, lowest level first), effort, and the colour theme (Default, Midnight, Forest, Sunset, Neon, Mono)
- **Agents**: subagents and workflows, with status, model, tokens and current tool
- **Sessions**: Claude Code sessions running on this machine (message them), and every session recorded for the current folder (resume them; `-p` marks a `claude -p` run). **filter** narrows both lists to sessions whose title, id or model holds every word you type, and the **all / typed / claude -p** chips pick which recorded sessions show (the pick is remembered); **pin** puts a session at the top of its list with a ★ (the pins are remembered, and a pinned session is never offered for clean up); **clean up** lists the sessions worth deleting as a checklist: empty ones and short `claude -p` runs (smoke tests, scheduled jobs) are ticked, one-prompt sessions untouched for 3 days are offered unticked, and live or /rename'd sessions are never offered. It deletes what you leave ticked, along with what each session left behind: its folder of subagent files and its entries in `file-history`, `session-env`, `security` and `todos`
- **Stop**: while Claude works a **stop** button at the end of the top strip ends the running turn (the same as Esc), and a background subagent gets a **stop** of its own. The pane also settles the moment you press Esc or Ctrl+C. A running session other than this one has no stop: Claude Code gives a mod no way to end another session, only to message it
- **Quick actions**: compact, /clear, /resume, /rewind, /cost, /context and a few ready prompts (edit `QUICK` in `register.tsx`)
- **Calendar**: a month grid of the days sessions in this folder were last used, with the sessions of the day you pick
- **Artifacts**: artifacts published this session and your claude.ai artifacts (**open** in the browser; **review** puts a review request in the prompt box for you to edit or send), read through the `claude-artifacts` MCP server where the session has it, else the built-in Artifact tool

Press a section's header to fold it; folded sections stay folded in later sessions, and Usage and Configuration show a one-line summary when folded. A toast warns when the 5-hour or weekly limit passes 80% and 90%, and when the context passes 85% (the Usage section then offers a **compact now** button).

## Requirements

A recent Claude Code with mod support. No Node.js or other runtime is needed. On Linux, opening artifact links needs `xdg-open`.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install session-hud --marketplace newtc22222/session-hud
```

Answer `y` to add the marketplace, then pick a scope (user is first). The mod is active at once; type `/hud` to open the pane.

From a shell:

```
claude plugin install session-hud --marketplace newtc22222/session-hud
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `newtc22222/session-hud`, then Add plugin.

To use the pane's buttons from the keyboard: press **ctrl+x tab** to move into the pane, Tab between buttons, Enter to press. Clicking works too.

To remove it: `claude plugin uninstall session-hud`.

## Notes

- A two-line summary strip tops the pane: what Claude is doing (a spinner and a sweeping bar while it works), then model, effort, context and 5-hour meters, cost and running agents. Scroll down and it stays pinned at the top of the pane.
- Meters ease to a new measurement instead of jumping, and a figure that crosses into another tone (70%, 90%) blinks while it moves.
- A subagent that finishes flashes ✓ done for a couple of seconds, then folds into a "N finished" line (press **show** to list them). Failed and killed agents always stay listed.

- Works on Windows, macOS, Linux and WSL: large transcripts are searched with `findstr` on Windows and `grep` elsewhere, files are deleted with `del`/`rmdir` or `rm`, and links open with `start`, `open` or `xdg-open`. It finds Claude Code's folder from the session's own transcript path, so a moved `CLAUDE_CONFIG_DIR` works too. Built and tested on Windows.
- The model buttons are read from the **Model** row of your configuration, so a model added to or removed from it shows without editing the mod (`default`, `best` and `opusplan` are left out, and a `[1m]` variant shows only where its base model is not offered). A button's version is found automatically: once a day, and after a Claude Code update, opening `/hud` sends each alias one very small request and reads which model answered. These count a little toward your usage, on every model offered; **daily check: off** stops them, and **refresh** asks whenever you want. `ANTHROPIC_DEFAULT_<FAMILY>_MODEL`, where set, wins over that; an alias that does not answer keeps the last version seen, or shows the family name alone. A model newer than your Claude Code build knows appears after you update Claude Code.
- The **versions** row switches to a specific model id with `/model`, listing up to the two newest per family besides the alias buttons. The ids are those found in your `modelSettings` and `availableModels` settings and in this session and recorded ones; one you no longer have access to is refused by `/model`.
- The effort buttons run `/effort`, which also saves that level as your default for new sessions.

## Developing

`claude plugin test .` runs the tests in `tests/`; `claude plugin validate .` checks the manifest and the hooks module. To run a local copy: `claude --plugin-dir <this folder>`.

## License

MIT, see [LICENSE](LICENSE).
