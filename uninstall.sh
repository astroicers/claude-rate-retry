#!/usr/bin/env bash
# uninstall.sh — 移除 claude-rate-retry hook
set -euo pipefail

HOOK_SCRIPT="$HOME/.claude/hooks/rate-limit-retry.mjs"
SETTINGS_FILE="$HOME/.claude/settings.json"
FLAG_FILE="$HOME/.claude/rate-limit-flag.json"
LOG_FILE="$HOME/.claude/rate-limit-retry.log"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; RESET='\033[0m'
log()  { echo -e "${CYAN}[uninstall]${RESET} $*"; }
ok()   { echo -e "${GREEN}[uninstall]${RESET} $*"; }
warn() { echo -e "${YELLOW}[uninstall]${RESET} $*"; }

# 移除 hook 腳本
if [[ -f "$HOOK_SCRIPT" ]]; then
  rm "$HOOK_SCRIPT"
  log "已移除 hook 腳本：$HOOK_SCRIPT"
else
  warn "找不到 hook 腳本，略過"
fi

# 從 settings.json 移除 hook 設定
if [[ -f "$SETTINGS_FILE" ]]; then
  log "從 settings.json 移除 rate-limit-retry hook..."
  node -e "
    const fs = require('fs');
    const settings = JSON.parse(fs.readFileSync('$SETTINGS_FILE', 'utf8'));

    if (settings.hooks) {
      ['StopFailure', 'UserPromptSubmit'].forEach(event => {
        if (!settings.hooks[event]) return;
        settings.hooks[event] = settings.hooks[event]
          .map(group => ({
            ...group,
            hooks: (group.hooks || []).filter(h =>
              !h.command?.includes('rate-limit-retry')
            )
          }))
          .filter(group => (group.hooks || []).length > 0);

        if (settings.hooks[event].length === 0) {
          delete settings.hooks[event];
        }
      });

      if (Object.keys(settings.hooks).length === 0) {
        delete settings.hooks;
      }
    }

    fs.writeFileSync('$SETTINGS_FILE', JSON.stringify(settings, null, 2));
    console.log('settings.json 已更新');
  "
else
  warn "找不到 settings.json，略過"
fi

# 清除 flag 和 log（可選）
read -rp "是否同時刪除 flag 檔和 log 檔？[y/N] " confirm
if [[ "${confirm,,}" == "y" ]]; then
  [[ -f "$FLAG_FILE" ]] && rm "$FLAG_FILE" && log "已移除 $FLAG_FILE"
  [[ -f "$LOG_FILE" ]]  && rm "$LOG_FILE"  && log "已移除 $LOG_FILE"
fi

ok "解除安裝完成，請重新啟動 VS Code"
