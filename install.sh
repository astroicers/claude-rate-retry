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

# 1. 建立 hook 目錄
mkdir -p "$HOOK_DIR"

# 2. 複製 hook 腳本
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cp "$SCRIPT_DIR/rate-limit-retry.mjs" "$HOOK_SCRIPT"
chmod +x "$HOOK_SCRIPT"
log "Hook 腳本已安裝到 $HOOK_SCRIPT"

# 3. 合併 settings.json
if [[ ! -f "$SETTINGS_FILE" ]]; then
  log "建立新的 settings.json..."
  cp "$SCRIPT_DIR/settings-hooks-snippet.json" "$SETTINGS_FILE"
else
  log "合併 hooks 設定到現有 settings.json..."
  
  # 用 node 做 JSON merge（避免破壞現有設定）
  node -e "
    const fs = require('fs');
    const existing = JSON.parse(fs.readFileSync('$SETTINGS_FILE', 'utf8'));
    const snippet = JSON.parse(fs.readFileSync('$SCRIPT_DIR/settings-hooks-snippet.json', 'utf8'));
    
    if (!existing.hooks) existing.hooks = {};
    
    // 合併 StopFailure
    if (!existing.hooks.StopFailure) {
      existing.hooks.StopFailure = snippet.hooks.StopFailure;
    } else {
      // 避免重複加入
      const hasRetry = existing.hooks.StopFailure.some(g =>
        g.hooks?.some(h => h.command?.includes('rate-limit-retry'))
      );
      if (!hasRetry) {
        existing.hooks.StopFailure.push(...snippet.hooks.StopFailure);
      } else {
        console.log('StopFailure hook 已存在，跳過');
      }
    }
    
    // 合併 UserPromptSubmit
    if (!existing.hooks.UserPromptSubmit) {
      existing.hooks.UserPromptSubmit = snippet.hooks.UserPromptSubmit;
    } else {
      const hasRetry = existing.hooks.UserPromptSubmit.some(g =>
        g.hooks?.some(h => h.command?.includes('rate-limit-retry'))
      );
      if (!hasRetry) {
        existing.hooks.UserPromptSubmit.push(...snippet.hooks.UserPromptSubmit);
      } else {
        console.log('UserPromptSubmit hook 已存在，跳過');
      }
    }
    
    fs.writeFileSync('$SETTINGS_FILE', JSON.stringify(existing, null, 2));
    console.log('settings.json 更新完成');
  "
fi

ok "安裝完成！"
echo ""
echo "  Hook 腳本 : $HOOK_SCRIPT"
echo "  設定檔    : $SETTINGS_FILE"
echo "  日誌      : ~/.claude/rate-limit-retry.log"
echo ""
warn "重新啟動 VS Code（或重新開啟 Claude Code session）讓設定生效"
