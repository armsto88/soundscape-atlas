/**
 * GET /api/admin/checks — every listener vote, for scripts/listener_checks.py import.
 * Administrators only. Save the page while signed in, e.g. as checks.json.
 * → { exported_at, votes: [{ user_name, item_id, verdict, what, created_at }] }
 */

import { getSessionUser, handle, isAdministrator, jsonResponse, notSignedIn } from "../../_lib/auth.js";
import { ensureCheckTables } from "../../_lib/checks.js";

export const onRequestGet = handle(async ({ request, env }) => {
  const actor = await getSessionUser(request, env);
  if (!actor) return notSignedIn();
  if (!await isAdministrator(env, actor)) return jsonResponse({ error: "Administrator access required." }, 403);
  await ensureCheckTables(env);
  const { results } = await env.DB.prepare(
    "SELECT user_name, item_id, verdict, what, created_at FROM check_votes ORDER BY created_at"
  ).all();
  return jsonResponse({ exported_at: new Date().toISOString(), votes: results });
});
