/**
 * POST /api/checks/vote — { item_id, verdict: right|wrong|unsure, what? } as the signed-in
 * listener. what (for a wrong one): bird, frog, insect, weather, people or unknown.
 * A listener may change an answer, except on an answer-key clip: there the first
 * answer stands, and Tom's answer is sent back so they can learn from it.
 * → { item_id, verdict, key: Tom's verdict on an answer-key clip, else null }
 */

import { getSessionUser, handle, jsonResponse, notSignedIn, readJson } from "../../_lib/auth.js";
import { checkQueue, DAILY_LIMIT, ensureCheckTables, validItemId, VERDICTS, WHATS } from "../../_lib/checks.js";

export const onRequestPost = handle(async (context) => {
  const { request, env } = context;
  const user = await getSessionUser(request, env);
  if (!user) return notSignedIn();
  await ensureCheckTables(env);

  const body = await readJson(request);
  if (!body) return jsonResponse({ error: "Invalid JSON body" }, 400);
  const { item_id: itemId, verdict } = body;
  const what = body.what ?? null;
  if (!validItemId(itemId)) return jsonResponse({ error: "A clip ID is required" }, 400);
  if (!VERDICTS.includes(verdict)) return jsonResponse({ error: "verdict must be right, wrong or unsure" }, 400);
  if (what !== null && (verdict !== "wrong" || !WHATS.includes(what))) {
    return jsonResponse({ error: `what must be one of ${WHATS.join(", ")}, with verdict wrong` }, 400);
  }
  const queue = await checkQueue(context);
  if (!queue.items.some((item) => item.id === itemId)) return jsonResponse({ error: "Clip not found" }, 404);

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [previous, key, recent] = await env.DB.batch([
    env.DB.prepare("SELECT verdict FROM check_votes WHERE user_name = ? AND item_id = ?").bind(user, itemId),
    env.DB.prepare("SELECT verdict FROM check_key WHERE item_id = ?").bind(itemId),
    env.DB.prepare("SELECT COUNT(*) AS n FROM check_votes WHERE user_name = ? AND created_at > ?").bind(user, since),
  ]);
  const keyVerdict = key.results[0]?.verdict ?? null;
  if (previous.results.length && keyVerdict) {
    return jsonResponse({ error: "This clip's first answer stands.", item_id: itemId,
      verdict: previous.results[0].verdict, key: keyVerdict }, 409);
  }
  if (recent.results[0].n >= DAILY_LIMIT) {
    return jsonResponse({ error: "That's a lot of checks for one day. Thank you! Please come back tomorrow." }, 429);
  }

  await env.DB.prepare(
    `INSERT INTO check_votes (user_name, item_id, verdict, what, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_name, item_id) DO UPDATE SET verdict = excluded.verdict, what = excluded.what,
       created_at = excluded.created_at`
  ).bind(user, itemId, verdict, what, new Date().toISOString()).run();
  return jsonResponse({ item_id: itemId, verdict, key: keyVerdict });
});
