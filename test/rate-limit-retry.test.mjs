// 單元測試：鎖住退避／flag 狀態機（純函式，不碰檔案系統）。
// 執行：node --test  或  npm test
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  INITIAL_WAIT_MS,
  BACKOFF_FACTOR,
  MAX_WAIT_MS,
  FLAG_TTL_MS,
  computeWaitMs,
  buildFlag,
  evaluateResume,
  isContinuePrompt,
  parseInput,
  buildUserPromptOutput,
  flagFileName,
} from "../.claude/hooks/rate-limit-retry.mjs";

test("computeWaitMs：第一次為基準，之後依倍率升階並受上限約束", () => {
  assert.equal(computeWaitMs(1), INITIAL_WAIT_MS);
  assert.equal(computeWaitMs(2), Math.round(INITIAL_WAIT_MS * BACKOFF_FACTOR));
  assert.equal(computeWaitMs(999), MAX_WAIT_MS); // clamp
  assert.equal(computeWaitMs(0), INITIAL_WAIT_MS); // 非法輸入 → 視為 1
  assert.equal(computeWaitMs(NaN), INITIAL_WAIT_MS);
});

test("buildFlag：無前一個 flag → count 1", () => {
  const flag = buildFlag({ session_id: "s1" }, null, 1000);
  assert.equal(flag.reason, "rate_limit");
  assert.equal(flag.session_id, "s1");
  assert.equal(flag.count, 1);
  assert.equal(flag.created_at, 1000);
  assert.equal(flag.wait_ms, INITIAL_WAIT_MS);
});

test("buildFlag：同 session 連續失敗 → count 升階", () => {
  const prev = { reason: "rate_limit", session_id: "s1", count: 1 };
  const flag = buildFlag({ session_id: "s1" }, prev, 2000);
  assert.equal(flag.count, 2);
  assert.equal(flag.wait_ms, computeWaitMs(2));
});

test("buildFlag：不同 session 的前 flag 不升階", () => {
  const prev = { reason: "rate_limit", session_id: "other", count: 5 };
  const flag = buildFlag({ session_id: "s1" }, prev, 2000);
  assert.equal(flag.count, 1);
});

test("buildFlag：缺 session_id 不爆，存成 null", () => {
  const flag = buildFlag({}, null, 0);
  assert.equal(flag.session_id, null);
  assert.equal(flag.count, 1);
});

test("evaluateResume：無 flag → none", () => {
  assert.deepEqual(evaluateResume(null, "s1", 0), { action: "none" });
  assert.deepEqual(evaluateResume({ reason: "other" }, "s1", 0), {
    action: "none",
  });
});

test("evaluateResume：超過 TTL → expired", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  const res = evaluateResume(flag, "s1", FLAG_TTL_MS + 1);
  assert.equal(res.action, "expired");
});

test("evaluateResume：session 不符 → wrong_session", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  const res = evaluateResume(flag, "s2", 1000);
  assert.equal(res.action, "wrong_session");
});

test("evaluateResume：等待時間 = 計畫值 - 已過時間，且非負", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  // 已過 1000ms → 還要等 4000ms
  assert.deepEqual(evaluateResume(flag, "s1", 1000), { action: "resume", waitMs: 4000 });
  // 已過超過計畫值 → 不再等
  assert.deepEqual(evaluateResume(flag, "s1", 9000), { action: "resume", waitMs: 0 });
});

test("evaluateResume：壞掉的 wait_ms 不會變 NaN（回歸：舊版殘缺 flag bug）", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0 }; // 無 wait_ms
  const res = evaluateResume(flag, "s1", 0);
  assert.equal(res.action, "resume");
  assert.ok(Number.isFinite(res.waitMs), "waitMs 必須是有限數");
  assert.equal(res.waitMs, INITIAL_WAIT_MS);
});

test("evaluateResume：等待受 MAX_WAIT_MS 約束", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 999999 };
  const res = evaluateResume(flag, "s1", 0);
  assert.equal(res.waitMs, MAX_WAIT_MS);
});

test("evaluateResume：flag 無 session_id 時不擋（沿用目前 session）", () => {
  const flag = { reason: "rate_limit", session_id: null, created_at: 0, wait_ms: 5000 };
  const res = evaluateResume(flag, "s1", 0);
  assert.equal(res.action, "resume");
});

test("evaluateResume：owned flag + 目前 session 為 null/空/undefined → wrong_session（回歸：M3 Hole 2）", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  assert.equal(evaluateResume(flag, null, 0).action, "wrong_session");
  assert.equal(evaluateResume(flag, "", 0).action, "wrong_session");
  assert.equal(evaluateResume(flag, undefined, 0).action, "wrong_session");
});

test("evaluateResume：過期的他人 flag → wrong_session（擁有權優先於 TTL，回歸：M3 Hole 1）", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  // s2 在 TTL 之後送 prompt：絕不能由 s2 清掉 s1 的 flag
  assert.equal(evaluateResume(flag, "s2", FLAG_TTL_MS + 1).action, "wrong_session");
});

test("evaluateResume：owned flag + 同 session 過期 → expired（自己可清自己的）", () => {
  const flag = { reason: "rate_limit", session_id: "s1", created_at: 0, wait_ms: 5000 };
  assert.equal(evaluateResume(flag, "s1", FLAG_TTL_MS + 1).action, "expired");
});

test("buildFlag：前 flag count 非整數（被竄改）→ 重設為 1", () => {
  const prev = { reason: "rate_limit", session_id: "s1", count: 2.5 };
  assert.equal(buildFlag({ session_id: "s1" }, prev, 0).count, 1);
});

test("isContinuePrompt：辨識繼續類訊息、忽略大小寫與空白", () => {
  for (const p of ["繼續", "继续", "continue", "  Continue ", "PROCEED", "go on"]) {
    assert.equal(isContinuePrompt(p), true, `應視為繼續：${JSON.stringify(p)}`);
  }
  for (const p of ["請幫我修 bug", "do the thing", "", undefined, null]) {
    assert.equal(isContinuePrompt(p), false, `不應視為繼續：${JSON.stringify(p)}`);
  }
});

test("parseInput：合法 JSON / 空字串 / 壞 JSON", () => {
  assert.deepEqual(parseInput('{"session_id":"x"}'), { session_id: "x" });
  assert.deepEqual(parseInput(""), {});
  assert.deepEqual(parseInput("not json"), {});
});

test("flagFileName：正常 UUID 原樣保留並加 .json", () => {
  assert.equal(
    flagFileName("9d6ae72d-2dff-41e2-ab9b-68522bcc739a"),
    "9d6ae72d-2dff-41e2-ab9b-68522bcc739a.json"
  );
});

test("flagFileName：null/空/undefined → _unknown.json", () => {
  assert.equal(flagFileName(null), "_unknown.json");
  assert.equal(flagFileName(undefined), "_unknown.json");
  assert.equal(flagFileName(""), "_unknown.json");
});

test("flagFileName：危險字元被消毒，無法 path traversal", () => {
  // 斜線、點、空白等都換成 _，結果檔名不含 / 或 ..
  for (const bad of ["../../etc/passwd", "a/b", "..", "a b", "xy"]) {
    const name = flagFileName(bad);
    assert.ok(!name.includes("/"), `不應含 /：${name}`);
    assert.ok(!name.includes(".."), `不應含 ..：${name}`);
    assert.match(name, /^[A-Za-z0-9_-]+\.json$/, `檔名需安全：${name}`);
  }
});

test("buildUserPromptOutput：符合 UserPromptSubmit additionalContext 契約", () => {
  const out = buildUserPromptOutput();
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.ok(
    typeof out.hookSpecificOutput.additionalContext === "string" &&
      out.hookSpecificOutput.additionalContext.length > 0
  );
});
