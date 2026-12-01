/**
 * GET /api/checks/me — the signed-in listener's checks so far:
 * { checks, key_answered, key_matched }: all their answers, and how many answer-key
 * clips they answered right or wrong and how many of those agreed with Tom.
 */

import { getSessionUser, handle, jsonResponse, notSignedIn } from "../../_lib/auth.js";
import { ensureCheckTables, listenerStats } from "../../_lib/checks.js";

export const onRequestGet = handle(async ({ request, env }) => {
  const user = await getSessionUser(request, env);
  if (!user) return notSignedIn();
  await ensureCheckTables(env);
  return jsonResponse(await listenerStats(env, user));
});
