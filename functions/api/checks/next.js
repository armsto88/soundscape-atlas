/**
 * GET /api/checks/next?species=<key>&n=10 — the next clips for the signed-in listener
 * to check: ones they have not answered, fewest votes first. Answer-key clips are
 * mixed in unannounced, more often for new listeners. species: a species key from
 * /api/checks.json (its scientific name in lower case); without it, any species.
 * → { items: [item ids], left: clips not yet answered, you: { checks, key_answered, key_matched } }
 */

import { getSessionUser, handle, jsonResponse, notSignedIn } from "../../_lib/auth.js";
import { checkQueue, ensureCheckTables, listenerStats, NEW_LISTENER_KEY_CLIPS } from "../../_lib/checks.js";

const KEY_SHARE_NEW = 0.5;  // answer-key share of the clips for a new listener
const KEY_SHARE = 0.1;      // and afterwards

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export const onRequestGet = handle(async (context) => {
  const { request, env } = context;
  const user = await getSessionUser(request, env);
  if (!user) return notSignedIn();
  await ensureCheckTables(env);

  const url = new URL(request.url);
  const n = Math.min(30, Math.max(1, Number.parseInt(url.searchParams.get("n") || "10", 10) || 10));
  const queue = await checkQueue(context);
  let items = queue.items;
  const speciesKey = url.searchParams.get("species");
  if (speciesKey) {
    const index = queue.species.findIndex((s) => s.key === speciesKey);
    if (index < 0) return jsonResponse({ error: "No clips of that species to check." }, 404);
    items = items.filter((item) => item.species === index);
  }

  const [mine, counts, keyRows] = await env.DB.batch([
    env.DB.prepare("SELECT item_id FROM check_votes WHERE user_name = ?").bind(user),
    env.DB.prepare("SELECT item_id, COUNT(*) AS n FROM check_votes GROUP BY item_id"),
    env.DB.prepare("SELECT item_id FROM check_key"),
  ]);
  const answered = new Set(mine.results.map((row) => row.item_id));
  const votes = new Map(counts.results.map((row) => [row.item_id, row.n]));
  const inKey = new Set(keyRows.results.map((row) => row.item_id));
  const you = await listenerStats(env, user);

  const open = items.filter((item) => !answered.has(item.id));
  const keyClips = shuffle(open.filter((item) => inKey.has(item.id)));
  // fewest votes first, in random order among equals
  const others = shuffle(open.filter((item) => !inKey.has(item.id)))
    .sort((a, b) => (votes.get(a.id) || 0) - (votes.get(b.id) || 0));
  const share = you.key_answered < NEW_LISTENER_KEY_CLIPS ? KEY_SHARE_NEW : KEY_SHARE;
  const picked = [];
  while (picked.length < n && (keyClips.length || others.length)) {
    const fromKey = keyClips.length && (!others.length || Math.random() < share);
    picked.push((fromKey ? keyClips : others).shift().id);
  }
  return jsonResponse({ items: picked, left: open.length, you });
});
