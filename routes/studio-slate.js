// The Slate in the Creative Studio (migration 061, utils/studio-slate.js,
// docs/studio-slate.md): the day's social pieces for every lane, on one page
// only Kyron opens (/admin/slate.html).
//
// Kyron only:
//   GET  /api/slate                      the pieces, his settings, and how many films wait in each room
//   GET  /api/slate/line                 the ten steps from footage to a post, and where work is piling up
//   POST /api/slate/pieces/:id/answer    { answer: yes | change | no | undo | pull | keep, note?, sure? }
//   POST /api/slate/answers              { ids, answer: yes | undo }: one yes for the pieces on his contact sheet
//   POST /api/slate/pieces/:id/posted    { url? }: he posted it himself
//   PUT  /api/slate/quota                { "Sky's the Limit": 4, …, picks?, keep_days?, slides_full? }: how many a day, and how much of it comes to him
//   PUT  /api/slate/posting              { lanes, youtube_privacy, tiktok, per_day, windows }
//   GET  /api/slate/clips                the footage index and its consent marks
//   POST /api/slate/clips/consent        { ids, consent }
// The slate's agents, with a slip (header x-slate-slip): good for an hour,
// made through the database, kept here only as a hash:
//   GET  /api/slate/agent                Kyron's answers, settings and marks they haven't read, and what's here
//   POST /api/slate/agent/pieces         { pieces }: add or update; says where to put each file
//   POST /api/slate/agent/taste          { reads: [{ id, taste, taste_why }] }: the creative read, which only sets the order
//   POST /api/slate/agent/clips          { clips }: keep the footage index current
//   POST /api/slate/agent/settings       { accounts, quota?, posting? }
//   POST /api/slate/agent/read           { pieces, clips, settings }: what they have read
//
// Nothing here posts anything. A yes is what the publisher waits for.

"use strict";

const express = require("express");
const crypto = require("crypto");
const { isStaff } = require("../utils/staff");
const { getSupabase } = require("../utils/supabase");
const W = require("../utils/workspaces");
const U = require("../utils/studio-slate");
const P = require("../utils/studio-pick");
const { line } = require("../utils/studio-line");
const { at: easternAt, eastern } = require("../utils/studio-day");

const router = express.Router();
const PIECE_COLS = "id,day,n,lane,format,aspect,title,hook,thumb_text,caption,hashtags,platforms,account,check_state,check_notes,consent,block,master,media,status,note,answered_by,answered_at,yes_at,read_at,publish_at,accounts,schedule_note,posted_at,posts,replaces,made_at,created_at,updated_at,taste,taste_why";
const CLIP_COLS = "id,lane,name,folder,shot_on,seconds,consent,marked_by,marked_at,read_at,updated_at";
const PAGE = 1000;
const now = () => new Date().toISOString();

const notSetUp = (e) => !!e && (["42P01", "42703", "PGRST205", "PGRST204"].includes(e.code) || /relation .* does not exist|Could not find the table/i.test(String(e.message || "")));
function fail(res, e, where) {
  if (notSetUp(e)) return res.status(503).json({ error: "slate_not_set_up" });
  console.error("[slate]", where || "", e && (e.message || e));
  return res.status(500).json({ error: "server_error" });
}
const safe = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => fail(res, e, req.path));
function withDb(req, res, next) {
  req.sb = getSupabase();
  if (!req.sb) return res.status(503).json({ error: "supabase_unavailable" });
  next();
}
function kyron(req, res, next) {
  if (!W.emailOf(req)) return res.status(401).json({ error: "not_authenticated" });
  if (!isStaff(req)) return res.status(403).json({ error: "owner_only" });
  next();
}
async function agent(req, res, next) {
  try {
    const slip = String(req.get("x-slate-slip") || "");
    if (!/^[0-9a-f]{64}$/.test(slip)) return res.status(401).json({ error: "slip_needed" });
    const { data, error } = await req.sb.from("slate_slips").select("token_hash,expires_at").eq("token_hash", crypto.createHash("sha256").update(slip).digest("hex")).maybeSingle();
    if (error) return fail(res, error, "slip");
    if (!data || Date.parse(data.expires_at) <= Date.now()) return res.status(401).json({ error: "slip_needed" });
    next();
  } catch (e) { fail(res, e, "slip"); }
}
router.use(withDb);

// Every row that matches, a page at a time.
async function all(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE || out.length >= 20000) return out;
  }
}
async function settings(sb) {
  const { data, error } = await sb.from("slate_settings").select("key,value,set_by,updated_at").limit(20);
  if (error) throw error;
  const by = Object.fromEntries((data || []).map((r) => [r.key, r]));
  return { rows: by, quota: by.quota ? by.quota.value : null, posting: by.posting ? by.posting.value : {}, accounts: by.accounts ? by.accounts.value.connected || [] : [], sync: by.sync ? by.sync.value : null };
}
async function put(sb, key, value, by) {
  const { error } = await sb.from("slate_settings").upsert({ key, value, set_by: by, updated_at: now() }, { onConflict: "key" });
  if (error) throw error;
}
// Every piece still in play, and the last 30 days of the ones that are done.
async function inPlay(sb, cols) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const [open, done] = await Promise.all([
    all(() => sb.from("slate_pieces").select(cols).in("status", ["review", "approved", "changes", "scheduled", "pull_requested", "failed", "blocked"]).order("day", { ascending: false })),
    all(() => sb.from("slate_pieces").select(cols).in("status", ["posted", "rejected", "pulled"]).gte("updated_at", since).order("updated_at", { ascending: false })),
  ]);
  return [...open, ...done];
}
const auto = (set) => (r) => U.route(r, set.posting, set.accounts).auto;
const picks = (rows, set, t) => P.today(rows, { now: t, quota: set.quota, auto: auto(set) });
// Today's picks on their own, for the number in the Studio's bar.
router.today = async (sb) => {
  const [rows, set] = await Promise.all([inPlay(sb, P.COLS), settings(sb)]);
  return picks(rows, set, new Date());
};
// Private links to these files. A file that hasn't arrived has none.
async function links(sb, rows) {
  const keys = rows.flatMap((r) => (r.media || []).map((m) => m.k)), out = new Map();
  if (!sb.storage) return out;
  for (let i = 0; i < keys.length; i += 400) {
    const { data, error } = await sb.storage.from(U.BUCKET).createSignedUrls(keys.slice(i, i + 400), U.URL_SECONDS);
    if (error) { console.warn("[slate] links:", error.message); continue; }
    for (const x of data || []) if (x && x.signedUrl) out.set(x.path, x.signedUrl);
  }
  return out;
}
// Films in the client rooms that wait on Kyron.
async function films(sb) {
  const { data, error } = await sb.from("workspace_reviews").select("workspace,status,cleared_at").in("status", ["review", "approved"]).limit(1000);
  if (error) return [];
  const { data: ws } = await sb.from("workspaces").select("slug,name").eq("status", "active");
  const n = new Map();
  for (const r of data || []) if (r.status === "approved" || !r.cleared_at) n.set(r.workspace, (n.get(r.workspace) || 0) + 1);
  return (ws || []).filter((w) => n.has(w.slug)).map((w) => ({ slug: w.slug, name: w.name, waiting: n.get(w.slug) }));
}

// ── Kyron ───────────────────────────────────────────────────────────────
router.get("/", kyron, safe(async (req, res) => {
  const sb = req.sb;
  const [rows, set, rooms, marks] = await Promise.all([
    inPlay(sb, PIECE_COLS), settings(sb), films(sb),
    all(() => sb.from("slate_clips").select("id,name,consent,folder,marked_at").order("id")),
  ]);
  const urls = await links(sb, rows), t = new Date(), today = picks(rows, set, t), day0 = easternAt(eastern(t.getTime()).ymd, 0), unmarked = marks.filter((c) => c.consent === "unknown");
  res.json({
    lanes: U.LANES, rooms: U.ROOM_OF, pieces: rows.map((r) => U.viewPiece(r, urls, set.posting, set.accounts)),
    today, learned: P.learned(rows), line: line({ now: t, pieces: rows, clips: marks, today, lanes: U.LANES, auto: auto(set) }),
    quota: set.quota, posting: set.posting, accounts: set.accounts, synced_at: set.sync ? set.sync.at : null, films: rooms,
    clips: { total: marks.length, unknown: unmarked.length, folders: new Set(unmarked.map((c) => c.folder || "")).size, marked_today: marks.filter((c) => c.marked_at && Date.parse(c.marked_at) >= day0).length },
  });
}));

// The line again after an answer, without the pieces and their links.
router.get("/line", kyron, safe(async (req, res) => {
  const sb = req.sb, t = new Date(), [rows, set, marks] = await Promise.all([inPlay(sb, P.COLS), settings(sb), all(() => sb.from("slate_clips").select("id,name,consent,folder").order("id"))]);
  res.json({ line: line({ now: t, pieces: rows, clips: marks, today: picks(rows, set, t), lanes: U.LANES, auto: auto(set) }), learned: P.learned(rows) });
}));

async function pieceOf(req, res) {
  if (!U.idOk(req.params.id)) { res.status(404).json({ error: "not_found" }); return null; }
  const { data, error } = await req.sb.from("slate_pieces").select(PIECE_COLS).eq("id", req.params.id).maybeSingle();
  if (error) { fail(res, error, "piece"); return null; }
  if (!data) { res.status(404).json({ error: "not_found" }); return null; }
  return data;
}
// Saved only if nothing moved it since it was read.
async function save(req, res, row, patch) {
  const { data, error } = await req.sb.from("slate_pieces").update({ ...patch, read_at: null, updated_at: now() }).eq("id", row.id).eq("status", row.status).select(PIECE_COLS);
  if (error) return fail(res, error, "piece_save");
  if (!data || !data.length) return res.status(409).json({ error: "changed_meanwhile" });
  const set = await settings(req.sb);
  res.json({ piece: U.viewPiece(data[0], await links(req.sb, data), set.posting, set.accounts) });
}
router.post("/pieces/:id/answer", kyron, safe(async (req, res) => {
  const row = await pieceOf(req, res); if (!row) return;
  const input = U.answerInput(req.body, row);
  if (input.error) return res.status(["too_late", "has_fix_note"].includes(input.error) ? 409 : 400).json({ error: input.error });
  const v = input.value, at = now(), said = "answered_at" in v ? {} : { answered_at: at, answered_by: W.emailOf(req) };
  return save(req, res, row, { ...said, ...v, ...(v.status === "approved" ? { yes_at: at, publish_at: null, schedule_note: null } : {}) });
}));
// The contact sheet: every piece on it in front of him, and one yes. A piece
// that needs a fix, or that moved since, is left as it was and named.
router.post("/answers", kyron, safe(async (req, res) => {
  const input = U.sheetInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { ids, answer } = input.value, sb = req.sb, done = [], left = [];
  const { data: rows, error } = await sb.from("slate_pieces").select(PIECE_COLS).in("id", ids);
  if (error) return fail(res, error, "answers");
  for (const id of ids) {
    const row = (rows || []).find((r) => r.id === id);
    if (!row) { left.push({ id, error: "not_found" }); continue; }
    if (answer === "yes" && row.status !== "review") { left.push({ id, error: "changed_meanwhile" }); continue; }
    const one = U.answerInput({ answer }, row);
    if (one.error) { left.push({ id, error: one.error }); continue; }
    const at = now(), v = one.value, said = "answered_at" in v ? {} : { answered_at: at, answered_by: W.emailOf(req) };
    const { data, error: e } = await sb.from("slate_pieces").update({ ...said, ...v, ...(v.status === "approved" ? { yes_at: at, publish_at: null, schedule_note: null } : {}), read_at: null, updated_at: at }).eq("id", id).eq("status", row.status).select(PIECE_COLS);
    if (e) return fail(res, e, "answers_save");
    if (!data || !data.length) { left.push({ id, error: "changed_meanwhile" }); continue; }
    done.push(data[0]);
  }
  const set = await settings(sb), urls = await links(sb, done);
  res.json({ pieces: done.map((r) => U.viewPiece(r, urls, set.posting, set.accounts)), left });
}));
// One no lane posts by itself: Kyron put it up.
router.post("/pieces/:id/posted", kyron, safe(async (req, res) => {
  const row = await pieceOf(req, res); if (!row) return;
  if (!["approved", "failed", "pulled"].includes(row.status)) return res.status(409).json({ error: "yes_first" });
  const raw = req.body && req.body.url, one = U.pieceInput({ id: row.id, lane: row.lane, day: row.day, title: row.title, posts: [{ platform: "Post", url: raw }] });
  if (raw && !one.news.posts.length) return res.status(400).json({ error: "invalid_link" });
  return save(req, res, row, { status: "posted", posted_at: now(), posts: one.news.posts });
}));

router.put("/quota", kyron, safe(async (req, res) => {
  const input = U.quotaInput(req.body, (await settings(req.sb)).quota);
  if (input.error) return res.status(400).json({ error: input.error });
  await put(req.sb, "quota", input.value, W.emailOf(req));
  res.json({ quota: input.value });
}));
router.put("/posting", kyron, safe(async (req, res) => {
  const set = await settings(req.sb), input = U.postingInput(req.body, set.accounts);
  if (input.error) return res.status(400).json({ error: input.error });
  await put(req.sb, "posting", input.value, W.emailOf(req));
  res.json({ posting: input.value });
}));

router.get("/clips", kyron, safe(async (req, res) => {
  const rows = await all(() => req.sb.from("slate_clips").select(CLIP_COLS).order("id"));
  res.json({ clips: rows.map((c) => ({ id: c.id, lane: c.lane, name: c.name, folder: c.folder, shot_on: c.shot_on, seconds: c.seconds == null ? null : Number(c.seconds), consent: c.consent, marked_at: c.marked_at })), words: U.CONSENT });
}));
router.post("/clips/consent", kyron, safe(async (req, res) => {
  const input = U.consentInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { ids, consent } = input.value, at = now(), off = consent === "unknown";
  let n = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await req.sb.from("slate_clips").update({ consent, marked_by: off ? null : "Kyron", marked_at: at, read_at: null, updated_at: at }).in("id", ids.slice(i, i + 100)).select("id");
    if (error) return fail(res, error, "consent");
    n += (data || []).length;
  }
  res.json({ marked: n, consent });
}));

// ── The slate's agents ──────────────────────────────────────────────────
router.get("/agent", agent, safe(async (req, res) => {
  const sb = req.sb;
  const [pieces, clips, set] = await Promise.all([
    all(() => sb.from("slate_pieces").select("id,status,note,check_state,answered_at,yes_at,read_at,posted_at,posts,media,updated_at,taste").order("id")),
    all(() => sb.from("slate_clips").select("id,consent,marked_at,read_at,updated_at").order("id")), settings(sb),
  ]);
  const said = pieces.filter((p) => p.answered_at && !p.read_at && ["approved", "changes", "rejected", "pull_requested", "posted"].includes(p.status));
  // An undo leaves nothing to say but "it's waiting again".
  const back = pieces.filter((p) => !p.answered_at && !p.read_at && p.status === "review" && p.updated_at);
  const setBy = (k) => (set.rows[k] && set.rows[k].set_by && set.rows[k].set_by !== "agent" && !set.rows[k].value.read ? set.rows[k].value : null);
  const urls = await links(sb, pieces.filter((p) => ["review"].includes(p.status)));
  res.json({
    answers: said.map((p) => ({ id: p.id, status: p.status, note: p.note, answered_at: p.answered_at, yes_at: p.yes_at, posted_at: p.posted_at, posts: p.posts, stamp: p.updated_at })),
    waiting_again: back.map((p) => ({ id: p.id, stamp: p.updated_at })),
    consent: clips.filter((c) => c.marked_at && !c.read_at).map((c) => ({ id: c.id, consent: c.consent, marked_at: c.marked_at, stamp: c.updated_at })),
    quota: setBy("quota"), posting: setBy("posting"),
    pieces: pieces.map((p) => ({ id: p.id, status: p.status, taste: p.taste == null ? null : p.taste, files_missing: p.status === "review" ? (p.media || []).filter((m) => !urls.has(m.k)).length : 0 })),
    clips: clips.map((c) => c.id),
  });
}));

router.post("/agent/pieces", agent, safe(async (req, res) => {
  const sent = req.body && Array.isArray(req.body.pieces) ? req.body.pieces : null;
  if (!sent || !sent.length || sent.length > 60) return res.status(400).json({ error: "send_1_to_60" });
  const sb = req.sb, store = sb.storage ? sb.storage.from(U.BUCKET) : null, out = [];
  const { data: here, error } = await sb.from("slate_pieces").select(PIECE_COLS).in("id", sent.map((p) => String((p && p.id) || "")));
  if (error) return fail(res, error, "agent_pieces");
  const old = new Map((here || []).map((r) => [r.id, r]));
  for (const p of sent) {
    const input = U.pieceInput(p), id = p && p.id;
    if (input.error) { out.push({ id: id || null, error: input.error }); continue; }
    const row = old.get(input.value.id), to = U.agentMove(row && row.status, input.status), at = now();
    // It can't answer for Kyron, or move a piece he has answered.
    if (!to) { out.push({ id: input.value.id, error: "not_yours_to_change", status: row ? row.status : null }); continue; }
    if (input.value.replaces && !old.has(input.value.replaces)) {
      const { data: prev } = await sb.from("slate_pieces").select("id").eq("id", input.value.replaces).maybeSingle();
      if (!prev) input.value.replaces = null;
    }
    let media = row ? row.media || [] : [];
    if (!row) {
      media = input.files;
      const { error: e } = await sb.from("slate_pieces").insert({ ...input.value, media, status: to, read_at: at, created_at: at, updated_at: at });
      if (e) { if (notSetUp(e)) return fail(res, e); out.push({ id: input.value.id, error: "not_saved" }); continue; }
    } else {
      // What it says can change only while it waits. Afterwards, only how the post went.
      const open = ["review", "blocked"].includes(row.status);
      if (open && input.files.length) media = input.files;
      const news = open ? {} : { publish_at: input.news.publish_at || row.publish_at, accounts: input.news.accounts.length ? input.news.accounts : row.accounts, schedule_note: input.news.schedule_note, posted_at: input.news.posted_at || row.posted_at, posts: input.news.posts.length ? input.news.posts : row.posts };
      const { data: ok, error: e } = await sb.from("slate_pieces").update({ ...(open ? { ...input.value, media } : news), status: to, updated_at: at, ...(open ? { read_at: at } : {}) }).eq("id", row.id).eq("status", row.status).select("id");
      if (e || !ok || !ok.length) { out.push({ id: row.id, error: "not_saved" }); continue; }
    }
    if (to === "review" && input.value.replaces) await sb.from("slate_pieces").update({ status: "superseded", updated_at: at }).eq("id", input.value.replaces).in("status", ["review", "blocked", "changes", "rejected"]);
    const uploads = [];
    if (store && media.length) {
      const { data: signed } = await store.createSignedUrls(media.map((m) => m.k), 60);
      const got = new Set((signed || []).filter((x) => x && x.signedUrl).map((x) => x.path));
      for (let i = 0; i < media.length; i++) {
        if (got.has(media[i].k)) continue;
        const { data: up, error: e } = await store.createSignedUploadUrl(media[i].k);
        if (e || !up) { uploads.push({ file: i, error: "storage_unavailable" }); continue; }
        uploads.push({ file: i, url: up.signedUrl });
      }
    }
    out.push({ id: input.value.id, status: to, added: !row, uploads });
  }
  res.json({ pieces: out });
}));

// The creative read. It moves a waiting piece up or down his list; it can't
// touch one he has answered.
router.post("/agent/taste", agent, safe(async (req, res) => {
  const sent = req.body && Array.isArray(req.body.reads) ? req.body.reads : null;
  if (!sent || !sent.length || sent.length > 400) return res.status(400).json({ error: "send_1_to_400" });
  let n = 0;
  for (const r of sent) {
    const v = U.tasteInput(r);
    if (!r || !U.idOk(r.id) || v.taste == null) continue;
    const { data, error } = await req.sb.from("slate_pieces").update(v).eq("id", r.id).in("status", ["review", "blocked"]).select("id");
    if (error) return fail(res, error, "agent_taste");
    n += (data || []).length;
  }
  res.json({ read: n, left: sent.length - n });
}));

router.post("/agent/clips", agent, safe(async (req, res) => {
  const sent = req.body && Array.isArray(req.body.clips) ? req.body.clips : null;
  if (!sent || !sent.length || sent.length > 500) return res.status(400).json({ error: "send_1_to_500" });
  const sb = req.sb, inputs = sent.map(U.clipInput).filter((x) => !x.error), known = new Set(), at = now();
  for (let i = 0; i < inputs.length; i += 100) {
    const { data, error } = await sb.from("slate_clips").select("id").in("id", inputs.slice(i, i + 100).map((x) => x.value.id));
    if (error) return fail(res, error, "agent_clips");
    for (const r of data || []) known.add(r.id);
  }
  // A clip that's here keeps Kyron's mark from here, whatever the agent sends.
  const fresh = inputs.filter((x) => !known.has(x.value.id)).map((x) => ({ ...x.value, consent: "unknown", marked_by: null, marked_at: null, ...(x.mark ? { ...x.mark, marked_at: x.mark.marked_at || at, read_at: at } : {}), updated_at: at }));
  if (fresh.length) { const { error } = await sb.from("slate_clips").insert(fresh); if (error) return fail(res, error, "agent_clips_add"); }
  for (const x of inputs.filter((y) => known.has(y.value.id))) { const { id, ...v } = x.value; const { error } = await sb.from("slate_clips").update(v).eq("id", id); if (error) return fail(res, error, "agent_clips_update"); }
  res.json({ added: fresh.length, updated: inputs.length - fresh.length, refused: sent.length - inputs.length });
}));

router.post("/agent/settings", agent, safe(async (req, res) => {
  const b = req.body || {}, sb = req.sb, set = await settings(sb), did = [];
  let accounts = set.accounts;
  if (b.accounts) { accounts = U.accountsInput(b.accounts); await put(sb, "accounts", { connected: accounts }, "agent"); did.push("accounts"); }
  // His settings are his: an agent only brings the old slate's over, once.
  if (b.quota && !set.quota) { const q = U.quotaInput(b.quota); if (!q.error) { await put(sb, "quota", q.value, "agent"); did.push("quota"); } }
  if (b.posting && !set.rows.posting) { const p = U.postingInput(b.posting, accounts); if (!p.error) { await put(sb, "posting", p.value, "agent"); did.push("posting"); } }
  res.json({ saved: did });
}));

router.post("/agent/read", agent, safe(async (req, res) => {
  const b = req.body || {}, sb = req.sb, at = now(), done = { pieces: 0, clips: 0 };
  for (const [key, table] of [["pieces", "slate_pieces"], ["clips", "slate_clips"]]) {
    for (const x of (Array.isArray(b[key]) ? b[key] : []).slice(0, 1000)) {
      // Only the answer they read: if he changed it since, it stays unread.
      const { data, error } = await sb.from(table).update({ read_at: at }).eq("id", String((x && x.id) || "")).eq("updated_at", String((x && x.stamp) || "")).select("id");
      if (error) return fail(res, error, "agent_read");
      done[key] += (data || []).length;
    }
  }
  if (b.settings === true) {
    const set = await settings(sb);
    for (const k of ["quota", "posting"]) if (set.rows[k] && set.rows[k].set_by !== "agent") { const { error } = await sb.from("slate_settings").update({ value: { ...set.rows[k].value, read: true } }).eq("key", k).eq("updated_at", set.rows[k].updated_at); if (error) return fail(res, error, "agent_read"); }
  }
  await put(sb, "sync", { at }, "agent");
  res.json({ read: done, at });
}));

module.exports = router;
