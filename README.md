# claude-rate-retry

A Claude Code hook that automatically handles `rate_limit` API errors — no more manually typing "繼續" every time the server throttles your session.

## How it works

Claude Code has a built-in [Hooks system](https://code.claude.com/docs/en/hooks) with a dedicated `StopFailure` event that fires when a turn ends due to an API error. This project uses two hooks:

```
rate_limit error hits
  → StopFailure(rate_limit) fires
  → hook waits with exponential backoff
  → writes a flag file
  → next time you send any message
  → UserPromptSubmit fires, reads the flag
  → injects "continue" context automatically
  → Claude resumes where it left off
```

No binary patching. No tmux required. No workflow change. Works transparently inside VS Code.

## Compatibility

| Tool | Status |
|---|---|
| VS Code + Claude Code extension | ✅ Native (hooks run inside the process) |
| Terminal `claude` | ✅ Same hooks system |
| [headroom](https://github.com/chopratejas/headroom) | ✅ No conflict — different hook events (`PreToolUse`/`SessionStart` vs `StopFailure`/`UserPromptSubmit`) |
| [claude-auto-retry](https://github.com/cheapestinference/claude-auto-retry) | ✅ No conflict — tmux layer vs hooks layer |

## Requirements

- Node.js 18+
- Claude Code v2.x (`@anthropic-ai/claude-code`)

## Install

```bash
git clone https://github.com/astroicers/claude-rate-retry.git
cd claude-rate-retry
chmod +x install.sh
./install.sh
```

Then **restart VS Code** (or reload your Claude Code session).

### What install does

1. Copies `.claude/hooks/rate-limit-retry.mjs` → `~/.claude/hooks/`
2. Merges `StopFailure` and `UserPromptSubmit` hooks into `~/.claude/settings.json`
   - Creates the file if it doesn't exist
   - Skips entries that are already present (idempotent)
   - Never removes existing hooks from other tools

## Uninstall

```bash
./uninstall.sh
```

Removes the hook script and cleans its entries from `settings.json`. Your other hooks are untouched.

## Configuration

Edit `~/.claude/hooks/rate-limit-retry.mjs` and adjust the constants at the top:

```js
const INITIAL_WAIT_MS = 5000;   // initial backoff before retry (ms)
const BACKOFF_FACTOR  = 1.5;    // multiplier for each consecutive hit
const MAX_WAIT_MS     = 60000;  // cap (ms)
const FLAG_TTL_MS     = 5 * 60 * 1000; // how long the flag stays valid
```

## Debug

Enable verbose logging to stderr:

```bash
export CLAUDE_SHIM_DEBUG=1
```

Logs are always written to `~/.claude/rate-limit-retry.log`.

## Headroom integration note

If you use Headroom, install it **before** this tool. Headroom writes a timestamped backup of `settings.json` during its install; running `install.sh` after ensures your rate-retry hooks land on top of Headroom's changes cleanly.

## License

MIT
