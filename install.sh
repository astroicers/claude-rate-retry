#!/usr/bin/env bash
# install.sh — 安裝 rate-limit-retry hook
set -euo pipefail

HOOK_DIR="$HOME/.claude/hooks"
SETTINGS_FILE="$HOME/.claude/settings.json"
HOOK_SCRIPT="$HOOK_DIR/rate-limit-retry.mjs"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; RESET='\033[0m'
log()  { echo -e "${CYAN}[install]${RESET} $*"; }
ok()   { echo -e "${GREEN}[install]${RESET} $*"; }
warn() { echo -e "${YELLOW}[install]${RESET} $*"; }

# 0. Deprecation 警告（不擋安裝，但明白告知已被內建功能取代）
warn "DEPRECATED：Claude Code 已內建 retry。建議改用 ~/.claude/settings.json 的"
warn "  env.CLAUDE_CODE_RETRY_WATCHDOG=1 + CLAUDE_CODE_MAX_RETRIES=15（見 README）。"
warn "  此 hook 已不再建議安裝；以下仍會繼續執行。"

# 1. 建立 hook 目錄
mkdir -p "$HOOK_DIR"

# 2. 複製 hook 腳本（來源在 repo 的 .claude/hooks/ 子目錄）
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_SCRIPT="$SCRIPT_DIR/.claude/hooks/rate-limit-retry.mjs"
if [[ ! -f "$SRC_SCRIPT" ]]; then
  warn "找不到來源腳本：$SRC_SCRIPT"
  exit 1
fi
cp "$SRC_SCRIPT" "$HOOK_SCRIPT"
chmod +x "$HOOK_SCRIPT"
log "Hook 腳本已安裝到 $HOOK_SCRIPT"

SNIPPET="$SCRIPT_DIR/settings-hooks-snippet.json"
if [[ ! -f "$SNIPPET" ]]; then
  warn "找不到設定範本：$SNIPPET"
  exit 1
fi

# 3. 合併 settings.json
if [[ ! -f "$SETTINGS_FILE" ]]; then
  log "建立新的 settings.json..."
  cp "$SNIPPET" "$SETTINGS_FILE"
else
  log "合併 hooks 設定到現有 settings.json..."

  # merge 前先備份，失敗時還原（避免半套狀態）
  BACKUP_FILE="$SETTINGS_FILE.rate-retry-bak.$(date +%Y%m%d%H%M%S)"
  cp "$SETTINGS_FILE" "$BACKUP_FILE"
  log "已備份原設定到 $BACKUP_FILE"

  # 用 node 做 JSON merge（避免破壞現有設定）
  if node -e "
    const fs = require('fs');
    let existing;
    try {
      existing = JSON.parse(fs.readFileSync('$SETTINGS_FILE', 'utf8'));
    } catch (e) {
      console.error('無法解析現有 settings.json：' + e.message);
      process.exit(1);
    }
    const snippet = JSON.parse(fs.readFileSync('$SNIPPET', 'utf8'));

    if (!existing.hooks || typeof existing.hooks !== 'object') existing.hooks = {};

    for (const event of ['StopFailure', 'UserPromptSubmit']) {
      if (!Array.isArray(existing.hooks[event])) {
        existing.hooks[event] = snippet.hooks[event];
        continue;
      }
      const hasRetry = existing.hooks[event].some(g =>
        g && Array.isArray(g.hooks) && g.hooks.some(h => h && h.command && h.command.includes('rate-limit-retry'))
      );
      if (hasRetry) {
        console.log(event + ' hook 已存在，跳過');
      } else {
        existing.hooks[event].push(...snippet.hooks[event]);
      }
    }

    fs.writeFileSync('$SETTINGS_FILE', JSON.stringify(existing, null, 2));
    console.log('settings.json 更新完成');
  "; then
    log "settings.json 合併成功"
  else
    warn "合併失敗，已還原原設定（$BACKUP_FILE）"
    cp "$BACKUP_FILE" "$SETTINGS_FILE"
    exit 1
  fi
fi

ok "安裝完成！"
echo ""
echo "  Hook 腳本 : $HOOK_SCRIPT"
echo "  設定檔    : $SETTINGS_FILE"
echo "  日誌      : ~/.claude/rate-limit-retry.log"
echo ""
warn "重新啟動 VS Code（或重新開啟 Claude Code session）讓設定生效"
