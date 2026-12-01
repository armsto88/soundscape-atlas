/**
 * Shared helpers for listener checks (functions/api/checks/*). The clips come from
 * /api/checks.json, which scripts/listener_checks.py queue writes: published audio
 * only, and without BirdNET's scores.
 */

export const VERDICTS = ["right", "wrong", "unsure"];
export const WHATS = ["bird", "frog", "insect", "weather", "people", "unknown"];
export const NEW_LISTENER_KEY_CLIPS = 5; // answer-key clips before a listener's votes can count
export const DAILY_LIMIT = 1000;         // votes per listener per 24 hours

export async function checkQueue({ env, request }) {
  const response = await env.ASSETS.fetch(new URL("/api/checks.json", request.url));
  if (!response.ok) throw new Error(`Check queue returned ${response.status}`);
  return response.json();
}

export function validItemId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 200;
}

// Created on first use (as in schema/d1_checks.sql), like the sessions table.
let tablesReady = false;

export async function ensureCheckTables(env) {
  if (tablesReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS check_votes (user_name TEXT NOT NULL, item_id TEXT NOT NULL, " +
      "verdict TEXT NOT NULL, what TEXT, created_at TEXT NOT NULL, PRIMARY KEY (user_name, item_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_check_votes_item ON check_votes (item_id)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_check_votes_user_time ON check_votes (user_name, created_at)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS check_key (item_id TEXT PRIMARY KEY, verdict TEXT NOT NULL)"),
  ]);
  tablesReady = true;
}

/** How a listener is doing: all their answers, and their agreement with the answer key. */
export async function listenerStats(env, user) {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM check_votes WHERE user_name = ?1) AS checks,
            COUNT(k.item_id) AS key_answered,
            COALESCE(SUM(v.verdict = k.verdict), 0) AS key_matched
       FROM check_votes v JOIN check_key k ON k.item_id = v.item_id
      WHERE v.user_name = ?1 AND v.verdict IN ('right', 'wrong')`
  ).bind(user).first();
  return { checks: row.checks, key_answered: row.key_answered, key_matched: row.key_matched };
}
