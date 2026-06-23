#!/usr/bin/env bash
# uninstall.sh — 移除 claude-rate-retry hook
#   ./uninstall.sh            移除 hook 與設定，互動詢問是否刪 flag/log
#   ./uninstall.sh --purge    移除 hook 與設定，並一併刪除 flag/log（非互動安全）
set -euo pipefail

HOOK_SCRIPT="$HOME/.claude/hooks/rate-limit-retry.mjs"
SETTINGS_FILE="$HOME/.claude/settings.json"
FLAG_DIR="$HOME/.claude/rate-limit-flags"
LEGACY_FLAG_FILE="$HOME/.claude/rate-limit-flag.json" # 舊制單檔
LOG_FILE="$HOME/.claude/rate-limit-retry.log"

PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1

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
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync('$SETTINGS_FILE', 'utf8'));
    } catch (e) {
      console.error('無法解析 settings.json，略過清理：' + e.message);
      process.exit(0);
    }

    if (settings.hooks) {
      ['StopFailure', 'UserPromptSubmit'].forEach(event => {
        if (!Array.isArray(settings.hooks[event])) return;
        settings.hooks[event] = settings.hooks[event]
          .map(group => ({
            ...group,
            hooks: (group.hooks || []).filter(h =>
              !(h.command && h.command.includes('rate-limit-retry'))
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

# 清除 flag 和 log
do_purge() {
  if [[ -d "$FLAG_DIR" ]];          then rm -rf "$FLAG_DIR";       log "已移除 $FLAG_DIR"; fi
  if [[ -f "$LEGACY_FLAG_FILE" ]];  then rm "$LEGACY_FLAG_FILE";   log "已移除 $LEGACY_FLAG_FILE"; fi
  if [[ -f "$LOG_FILE" ]];          then rm "$LOG_FILE";           log "已移除 $LOG_FILE"; fi
}

if [[ "$PURGE" == "1" ]]; then
  do_purge
elif [[ -t 0 ]]; then
  read -rp "是否同時刪除 flag 檔和 log 檔？[y/N] " confirm || true # EOF(Ctrl-D) 不中止
  if [[ "${confirm,,}" == "y" ]]; then
    do_purge
  fi
else
  warn "非互動模式：保留 flag 與 log（要一併刪除請用 ./uninstall.sh --purge）"
fi

ok "解除安裝完成，請重新啟動 VS Code"
