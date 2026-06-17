#!/usr/bin/env node
/**
 * rate-limit-retry.mjs
 * Claude Code StopFailure hook — 自動處理 rate_limit 錯誤
 *
 * 原理：
 *   StopFailure hook 在 API 錯誤結束 turn 時觸發。
 *   Claude Code 透過 stdin 傳入 JSON，hook 透過 stdout 回傳指令。
 *   雖然官方說 "output and exit code are ignored"，但搭配
 *   UserPromptSubmit hook 可以在下次 prompt 時注入重試上下文。
 *
 *   實際最有效的做法是：
 *   StopFailure(rate_limit) → 等待 → 寫入 flag 檔 → 
 *   UserPromptSubmit 讀到 flag → 注入「繼續」context
 *
 * 安裝：
 *   1. 把這個檔案放到 ~/.claude/hooks/rate-limit-retry.mjs
 *   2. 把下方的 settings.json 片段合併進 ~/.claude/settings.json
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { homedir } from "os";
import { join } from "path";

const HOOK_DIR = join(homedir(), ".claude", "hooks");
const FLAG_FILE = join(homedir(), ".claude", "rate-limit-flag.json");
const LOG_FILE = join(homedir(), ".claude", "rate-limit-retry.log");

// ── 工具函式 ──────────────────────────────────────────────────────
const ts = () => new Date().toISOString();

function log(msg) {
  try {
    const line = `[${ts()}] ${msg}\n`;
    writeFileSync(LOG_FILE, line, { flag: "a" });
  } catch {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── 讀取 stdin ────────────────────────────────────────────────────
async function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => {
      try {
        resolve(JSON.parse(data));
      } catch {
        resolve({});
      }
    });
    // 如果 3 秒沒有 stdin，直接繼續
    setTimeout(() => resolve({}), 3000);
  });
}

// ── StopFailure handler ───────────────────────────────────────────
async function handleStopFailure(input) {
  const { error_type, error_message, session_id } = input;

  log(`StopFailure: error_type=${error_type} session=${session_id}`);
  log(`  message: ${error_message}`);

  // 計算等待時間（指數退避）
  let waitMs = 5000;
  try {
    if (existsSync(FLAG_FILE)) {
      const flag = JSON.parse(readFileSync(FLAG_FILE, "utf8"));
      if (flag.session_id === session_id) {
        // 同一 session 的連續 rate limit
        waitMs = Math.min(flag.wait_ms * 1.5, 60000);
      }
    }
  } catch {}

  log(`  等待 ${waitMs / 1000}s 後重試...`);

  // 寫入 flag，讓 UserPromptSubmit hook 知道要注入「繼續」
  writeFileSync(
    FLAG_FILE,
    JSON.stringify({
      session_id,
      timestamp: ts(),
      wait_ms: waitMs,
      error_type,
      auto_continue: true,
    }),
    "utf8"
  );

  // 等待
  await sleep(waitMs);

  log(`  等待完成，準備繼續`);

  // StopFailure 的 output 雖然被忽略，但我們已寫好 flag
  // UserPromptSubmit hook 會在使用者下次輸入時讀取並自動注入
  process.exit(0);
}

// ── UserPromptSubmit handler ──────────────────────────────────────
async function handleUserPromptSubmit(input) {
  const { session_id, prompt } = input;

  // 檢查是否有 rate limit flag
  if (!existsSync(FLAG_FILE)) {
    process.exit(0);
    return;
  }

  let flag;
  try {
    flag = JSON.parse(readFileSync(FLAG_FILE, "utf8"));
  } catch {
    process.exit(0);
    return;
  }

  // flag 超過 5 分鐘就忽略
  const age = Date.now() - new Date(flag.timestamp).getTime();
  if (age > 5 * 60 * 1000 || !flag.auto_continue) {
    process.exit(0);
    return;
  }

  log(`UserPromptSubmit: 偵測到 rate-limit flag，注入繼續指令`);

  // 清除 flag
  try {
    writeFileSync(FLAG_FILE, JSON.stringify({ auto_continue: false }), "utf8");
  } catch {}

  // 如果使用者輸入的已經是「繼續」類型，不做任何事
  const normalized = (prompt || "").trim().toLowerCase();
  if (["繼續", "continue", "go on", "proceed"].includes(normalized)) {
    process.exit(0);
    return;
  }

  // 在 prompt 前加上系統說明，告訴 Claude 這是 rate limit 後的恢復
  const additionalContext =
    "[系統提示] 剛才因 API rate limit 暫時中斷，已自動恢復。請繼續之前未完成的工作。";

  // 輸出 UserPromptSubmit 的 hookSpecificOutput
  const output = {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext,
    },
  };

  process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

// ── 主程式：根據 hook 事件類型分流 ───────────────────────────────
async function main() {
  // Hook 類型從環境變數或 argv 判斷
  const hookEvent =
    process.env.CLAUDE_HOOK_EVENT ||
    process.argv[2] ||
    "StopFailure";

  const input = await readStdin();

  log(`Hook 觸發: ${hookEvent}`);

  switch (hookEvent) {
    case "StopFailure":
      await handleStopFailure(input);
      break;
    case "UserPromptSubmit":
      await handleUserPromptSubmit(input);
      break;
    default:
      log(`未知 hook 事件: ${hookEvent}`);
      process.exit(0);
  }
}

main().catch((err) => {
  log(`Fatal error: ${err.message}`);
  process.exit(0); // hook 出錯時不要阻塞 Claude
});
