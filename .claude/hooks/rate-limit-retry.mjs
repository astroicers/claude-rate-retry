#!/usr/bin/env node
/**
 * rate-limit-retry.mjs
 * Claude Code hook — 協助從 rate_limit API 錯誤中恢復。
 *
 * 兩個協作的 hook 共用一個 flag 檔：
 *   StopFailure(rate_limit)：turn 因 API 錯誤結束時觸發。官方契約明定此事件的
 *     stdout 與 exit code「都會被忽略」、且「無法 block」——所以它只能做 side
 *     effect：寫下一個 flag 檔記錄這次 rate_limit；它不能真的等待或讓 Claude 續跑。
 *   UserPromptSubmit：你下次送出訊息時觸發。它讀取 flag、（必要時）等待一小段
 *     退避時間，再透過 hookSpecificOutput.additionalContext 注入「請接續」context，
 *     最後清掉 flag。
 *
 * 因此「恢復」是「輔助式」而非「全自動」：你仍要送出下一則訊息，但不必再自己打
 * 「繼續」或重述上下文。細節與限制見 README。
 *
 * Hook 契約來源：https://code.claude.com/docs/en/hooks（已記錄於 .asp-fact-check.md）
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  mkdirSync,
  realpathSync,
  readdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// ── 可調設定 ───────────────────────────────────────────────────────
export const INITIAL_WAIT_MS = 5000; // 第一次 rate_limit 後的退避基準（ms）
export const BACKOFF_FACTOR = 1.5; // 同一 session 連續失敗的倍率
export const MAX_WAIT_MS = 25000; // 等待上限；刻意 < UserPromptSubmit 的 30s timeout
export const FLAG_TTL_MS = 5 * 60 * 1000; // flag 多久內有效（ms）

// ── 路徑 ───────────────────────────────────────────────────────────
const CLAUDE_DIR = join(homedir(), ".claude");
// 每個 session 一個 flag 檔，避免多個並行 session 互相覆蓋同一個檔。
const FLAG_DIR = join(CLAUDE_DIR, "rate-limit-flags");
const LEGACY_FLAG_FILE = join(CLAUDE_DIR, "rate-limit-flag.json"); // 舊制單檔，遷移時清除
const LOG_FILE = join(CLAUDE_DIR, "rate-limit-retry.log");

const DEBUG = !!process.env.CLAUDE_SHIM_DEBUG;

// ── 純函式（無 I/O，可單元測試） ──────────────────────────────────
/** 依連續失敗次數計算退避時間。count 從 1 起算。 */
export function computeWaitMs(
  count,
  { initial = INITIAL_WAIT_MS, factor = BACKOFF_FACTOR, max = MAX_WAIT_MS } = {}
) {
  const n = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1;
  const raw = initial * Math.pow(factor, n - 1);
  return Math.min(Math.round(raw), max);
}

/** StopFailure：依「目前 stdin」與「上一個 flag」組出要寫入的新 flag。 */
export function buildFlag(input, prevFlag, now) {
  const sessionId = input?.session_id ?? null;
  let count = 1;
  if (
    prevFlag &&
    prevFlag.reason === "rate_limit" &&
    prevFlag.session_id === sessionId &&
    Number.isInteger(prevFlag.count) &&
    prevFlag.count >= 1
  ) {
    count = prevFlag.count + 1; // 同 session 尚未恢復就又失敗 → 升階
  }
  return {
    reason: "rate_limit",
    session_id: sessionId,
    count,
    created_at: now,
    wait_ms: computeWaitMs(count),
  };
}

/** UserPromptSubmit：判斷該不該恢復、還要再等多久。 */
export function evaluateResume(flag, sessionId, now, ttlMs = FLAG_TTL_MS) {
  if (!flag || flag.reason !== "rate_limit") return { action: "none" };

  // 擁有權優先（必須排在 TTL 之前）：有主人的 flag 只能被同一個 session 消費。
  // 排在 TTL 前 → 過期的他人 flag 不會被別的 session 清掉（Hole 1）。
  // 不要求 sessionId 為 truthy → session_id 為 null/空 的 prompt 也不能消費他人 flag（Hole 2）。
  // 例外：flag 沒有主人（session_id 為空）時沿用目前 session，作為相容後備。
  if (flag.session_id && flag.session_id !== sessionId) {
    return { action: "wrong_session" };
  }

  const age = now - (Number.isFinite(flag.created_at) ? flag.created_at : 0);
  if (age > ttlMs) return { action: "expired" };

  const planned = Number.isFinite(flag.wait_ms) ? flag.wait_ms : INITIAL_WAIT_MS;
  const waitMs = Math.min(Math.max(0, planned - age), MAX_WAIT_MS);
  return { action: "resume", waitMs };
}

const CONTINUE_PROMPTS = new Set([
  "繼續",
  "继续",
  "continue",
  "go on",
  "proceed",
]);
/** 使用者自己就輸入了「繼續」之類 → 不必再額外注入 context。 */
export function isContinuePrompt(prompt) {
  return CONTINUE_PROMPTS.has((prompt || "").trim().toLowerCase());
}

export function buildContext() {
  return [
    "[rate-limit-retry] 上一個 turn 是因為 API rate_limit 錯誤而中斷，",
    "不是因為你完成了工作。請安靜地從剛才中斷的地方接續未完成的任務，",
    "不要要求使用者重述需求或重新開始。",
  ].join("");
}

export function buildUserPromptOutput() {
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: buildContext(),
    },
  };
}

/** 安全解析 hook 從 stdin 傳入的 JSON。 */
export function parseInput(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * 由 session_id 算出 flag 檔名（不含目錄）。
 * 過濾掉非 [A-Za-z0-9_-] 的字元，避免 path traversal；空值用 _unknown。
 */
export function flagFileName(sessionId) {
  const safe = String(sessionId ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  return `${safe || "_unknown"}.json`;
}

// ── I/O 包裝（執行期才用到） ──────────────────────────────────────
const ts = () => new Date().toISOString();

function log(msg) {
  const line = `[${ts()}] ${msg}`;
  if (DEBUG) process.stderr.write(line + "\n");
  try {
    mkdirSync(dirname(LOG_FILE), { recursive: true });
    writeFileSync(LOG_FILE, line + "\n", { flag: "a" });
  } catch {
    /* logging 失敗絕不能讓 hook 出錯 */
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const flagPath = (sessionId) => join(FLAG_DIR, flagFileName(sessionId));

function readFlagFile(sessionId) {
  try {
    return JSON.parse(readFileSync(flagPath(sessionId), "utf8"));
  } catch {
    return null;
  }
}

function writeFlagFile(sessionId, flag) {
  try {
    mkdirSync(FLAG_DIR, { recursive: true });
    writeFileSync(flagPath(sessionId), JSON.stringify(flag, null, 2));
    return true;
  } catch (e) {
    log(`寫入 flag 失敗：${e.message}`);
    return false;
  }
}

function clearFlagFile(sessionId) {
  try {
    const p = flagPath(sessionId);
    if (existsSync(p)) unlinkSync(p);
  } catch (e) {
    log(`清除 flag 失敗：${e.message}`);
  }
}

/** 清掉過期的殘留 flag 檔（被遺棄的 session）＋ 舊制單檔。便宜，每次 prompt 跑一次。 */
function sweepExpired(now, ttlMs = FLAG_TTL_MS) {
  // 遷移：刪掉舊制的單一 flag 檔
  try {
    if (existsSync(LEGACY_FLAG_FILE)) unlinkSync(LEGACY_FLAG_FILE);
  } catch {
    /* ignore */
  }
  let files;
  try {
    files = readdirSync(FLAG_DIR);
  } catch {
    return; // 目錄還不存在，沒東西可掃
  }
  for (const name of files) {
    if (!name.endsWith(".json")) continue;
    const p = join(FLAG_DIR, name);
    try {
      const flag = JSON.parse(readFileSync(p, "utf8"));
      const created = Number.isFinite(flag.created_at) ? flag.created_at : 0;
      if (now - created > ttlMs) unlinkSync(p);
    } catch {
      // 壞掉/無法解析的殘檔，直接刪
      try {
        unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    let done = false;
    let timer;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(data);
    };
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => (data += c));
      process.stdin.on("end", finish);
      process.stdin.on("error", finish);
    } catch {
      return finish();
    }
    timer = setTimeout(finish, 3000); // stdin 沒進來時的保險
    if (timer.unref) timer.unref(); // 別讓這個 timer 拖住 process 結束
  });
}

/** 確保 stdout 真的寫出去再結束——process.exit() 會截斷未 flush 的 pipe 輸出。 */
function emit(str) {
  return new Promise((resolve) => {
    if (!str) return resolve();
    process.stdout.write(str, () => resolve());
  });
}

// ── handlers ───────────────────────────────────────────────────────
function handleStopFailure(input) {
  const sessionId = input?.session_id ?? null;
  const prev = readFlagFile(sessionId); // 只看自己 session 的舊 flag
  const flag = buildFlag(input, prev, Date.now());
  writeFlagFile(sessionId, flag);
  log(
    `StopFailure：記錄 rate_limit flag（session=${flag.session_id}, count=${flag.count}, wait_ms=${flag.wait_ms}）`
  );
  // StopFailure 的 output／exit code 都被 Claude Code 忽略，這裡只做 side effect。
}

async function handleUserPromptSubmit(input) {
  const sessionId = input?.session_id ?? null;
  sweepExpired(Date.now()); // 順手清掉被遺棄 session 的殘檔＋舊制單檔
  const flag = readFlagFile(sessionId); // 只讀自己 session 的 flag
  const decision = evaluateResume(flag, sessionId, Date.now());

  if (decision.action === "none") return "";
  if (decision.action === "expired") {
    log("flag 已過期，清除");
    clearFlagFile(sessionId);
    return "";
  }
  if (decision.action === "wrong_session") {
    // 每 session 獨立檔後實務上不會踩到，保留作為防線
    log(`flag 屬於 session ${flag.session_id}，非 ${sessionId}，保留不動`);
    return "";
  }

  // action === "resume"
  if (decision.waitMs > 0) {
    log(`恢復前等待 ${decision.waitMs}ms`);
    await sleep(decision.waitMs);
  }
  clearFlagFile(sessionId);

  if (isContinuePrompt(input?.prompt)) {
    log("使用者已輸入繼續類 prompt，僅清除 flag");
    return "";
  }

  log(`為 session ${sessionId} 注入接續 context`);
  return JSON.stringify(buildUserPromptOutput());
}

async function main() {
  const event = process.env.CLAUDE_HOOK_EVENT || process.argv[2] || "";
  const input = parseInput(await readStdin());
  log(`hook 觸發：${event || "(未指定)"}`);

  let output = "";
  if (event === "StopFailure") {
    handleStopFailure(input);
  } else if (event === "UserPromptSubmit") {
    output = await handleUserPromptSubmit(input);
  } else {
    log(`未知 hook 事件：${event}`);
  }

  await emit(output);
  process.exit(0);
}

// 只有「被當成腳本直接執行」時才跑 main；被 import（測試）時不跑。
function isMainModule() {
  try {
    if (!process.argv[1]) return false;
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    log(`Fatal：${err?.message ?? err}`);
    process.exit(0); // hook 出錯時不要卡住 Claude
  });
}
