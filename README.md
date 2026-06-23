# claude-rate-retry

> [!WARNING]
> **Deprecated & archived.** Claude Code retries transient rate-limit errors itself — better than this hook ever could. The real fix is two env vars in `~/.claude/settings.json` (then restart), no hook needed:
> ```json
> { "env": { "CLAUDE_CODE_MAX_RETRIES": "15", "CLAUDE_CODE_RETRY_WATCHDOG": "1" } }
> ```
> `CLAUDE_CODE_RETRY_WATCHDOG=1` retries `429`/`529` capacity errors **indefinitely** (the "Server is temporarily limiting requests" case, common with many parallel windows). This hook is superseded: its `StopFailure` event fires only *after* those built-in retries are already exhausted and it cannot re-send the request — all it can do is inject "continue" context onto your next message. **Neither** approach helps a real **usage-limit (quota)** exhaustion ("You've hit your usage limit") — that only clears with time or a plan upgrade. See [Claude Code error reference](https://code.claude.com/docs/en/errors). Kept public for reference only.

A Claude Code hook that helps you recover from `rate_limit` API errors — so when the server throttles your session, your **next message automatically carries "continue where you left off" context** and you don't have to re-explain anything or manually tell it to continue.

> **What it is — and isn't.** Claude Code's `StopFailure` event is *side-effect only*: the [docs](https://code.claude.com/docs/en/hooks) state its "output and exit code are ignored" and it **cannot block**. So this tool cannot pause your session and silently resume on its own. What it *does* is record a flag the instant a `rate_limit` error ends a turn, and then — the next time **you** send any message — inject the resume context for you. Recovery is **assisted**, not fully automatic. If you want a layer that truly auto-resumes without you sending a message, you need an external wrapper (see [claude-auto-retry](https://github.com/cheapestinference/claude-auto-retry)); this hook composes fine with it.

## First, tune Claude Code's built-in retry (the primary lever)

Claude Code **already** auto-retries transient API failures — server errors, `overloaded`/`529`, request timeouts, `429` throttles, dropped connections — **up to 10× with exponential backoff** (`Retrying in Ns · attempt x/y`). When you actually *see* a rate-limit error, those retries were already exhausted. So tune them first — set these in `~/.claude/settings.json` and **restart** Claude Code:

```json
{
  "env": {
    "CLAUDE_CODE_MAX_RETRIES": "15",
    "CLAUDE_CODE_RETRY_WATCHDOG": "1"
  }
}
```

- [`CLAUDE_CODE_MAX_RETRIES`](https://code.claude.com/docs/en/env-vars) — retry attempts (default 10, capped at 15).
- [`CLAUDE_CODE_RETRY_WATCHDOG`](https://code.claude.com/docs/en/env-vars) — set to `1` to retry `429`/`529` **capacity** errors *indefinitely* instead of giving up. This is the real fix for "Server is temporarily limiting requests" when you run many parallel windows (see [errors reference](https://code.claude.com/docs/en/errors)).

**This hook does not retry.** The `StopFailure` event fires only *after* those built-in retries have failed and the turn has ended; it cannot re-send the request. All this hook adds is "continue" context on your *next* message. Treat it as a small convenience on top of the settings above — not a replacement — and note that **neither** helps a genuine **usage-limit (quota)** exhaustion, which only clears with time or a plan upgrade.

## How it works

Claude Code has a built-in [Hooks system](https://code.claude.com/docs/en/hooks). This project uses two hooks coordinating through a **per-session** flag file (`~/.claude/rate-limit-flags/<session-id>.json`), so multiple Claude Code windows open at once never clobber each other:

```
rate_limit error ends a turn
  → StopFailure(rate_limit) fires
  → hook writes a per-session flag file (rate-limit-flags/<id>.json)  ← side effect only
        … you send your next message …
  → UserPromptSubmit fires, reads the flag
  → (optionally waits out a short backoff, capped < 30s)
  → injects "continue" context via additionalContext
  → clears the flag
  → Claude resumes the interrupted task on the message you just sent
```

(Note the indentation: the only step that happens without you is writing the flag. The resume rides on **your next message** — that's the "assisted, not automatic" part.)

No binary patching. No tmux required. No workflow change. Works transparently inside VS Code.

## Limitations

- **Transient server `rate_limit` only.** This handles the "Server is temporarily limiting requests (not your usage limit)" errors. It does **not** bypass **"You've hit your usage limit"** — when your plan's quota is exhausted, even a perfectly-injected resume will just fail again until the quota resets. Different problem, different fix.
- **Resume rides on the same session's next message.** Recovery happens when *that* rate-limited session submits its next prompt. If you abandon a rate-limited window and never message it again, its flag simply expires (`FLAG_TTL_MS`) and is swept — another window won't pick it up (by design, to avoid cross-session contamination).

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
   - **Backs it up first** (`settings.json.rate-retry-bak.<timestamp>`) and restores the backup if the merge fails
   - Skips entries that are already present (idempotent)
   - Never removes existing hooks from other tools

## Uninstall

```bash
./uninstall.sh            # remove hook + settings; ask before deleting flag/log
./uninstall.sh --purge    # also delete flag/log, no prompt (safe for non-interactive use)
```

Removes the hook script and cleans its entries from `settings.json`. Your other hooks are untouched.

## Configuration

Edit `~/.claude/hooks/rate-limit-retry.mjs` and adjust the exported constants near the top:

```js
export const INITIAL_WAIT_MS = 5000;            // backoff before the first retry (ms)
export const BACKOFF_FACTOR  = 1.5;             // multiplier for consecutive hits in one session
export const MAX_WAIT_MS      = 25000;          // cap (ms) — kept below UserPromptSubmit's 30s timeout
export const FLAG_TTL_MS      = 5 * 60 * 1000;  // how long the flag stays actionable (ms)
```

Notes:
- The backoff is applied in the **UserPromptSubmit** hook (the only one that can actually wait). It only sleeps the *remainder* of the window — if you took longer than `INITIAL_WAIT_MS` to send your next message, it waits nothing.
- `BACKOFF_FACTOR` escalates the wait only when the **same session** hits `rate_limit` repeatedly before you resume.
- Keep `MAX_WAIT_MS` under **30000**. `UserPromptSubmit` hooks have a 30-second default timeout; if you raise the cap, also raise the hook's `timeout` in `settings.json`.
- Flags are **per-session files** (`~/.claude/rate-limit-flags/<session-id>.json`): each Claude Code window has its own flag, so several windows can be rate-limited at once without overwriting each other, and a `rate_limit` in session A never injects context into session B. Abandoned flags are swept once they pass `FLAG_TTL_MS`.
- If your next message is itself a continue-style prompt (`continue` / `go on` / `proceed` / `繼續` / `继续`), the hook just clears the flag and skips the extra context injection, so you never get a double "continue".

## Debug

Enable verbose logging to stderr:

```bash
export CLAUDE_SHIM_DEBUG=1
```

Logs are always written to `~/.claude/rate-limit-retry.log` regardless of the flag.

## Test

```bash
npm test        # or: node --test
```

Unit tests cover the backoff/flag state machine (`computeWaitMs`, `buildFlag`, `evaluateResume`, prompt detection, input parsing) without touching the filesystem.

## Headroom integration note

If you use Headroom, install it **before** this tool. Headroom writes a timestamped backup of `settings.json` during its install; running `install.sh` after ensures your rate-retry hooks land on top of Headroom's changes cleanly. (This tool also makes its own backup before merging.)

## License

MIT
