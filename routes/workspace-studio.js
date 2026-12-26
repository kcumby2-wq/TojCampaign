// The Studio in a client room (migration 059, utils/workspace-studio.js,
// docs/workspaces.md). Mounted by routes/workspaces.js, which has already
// checked that this person is on this room.
//
// Kyron only:
//   PATCH /api/workspaces/:ws/studio                { on }: the room's switch
//   POST  /api/workspaces/:ws/reviews/upload        { bytes }: where to put a video
//   POST  /api/workspaces/:ws/reviews               { id, title, caption?, set_name?, saved_to?, consent_ok, replaces? }
//   POST  /api/workspaces/:ws/reviews/:id/clear     Kyron's yes, before or after the room's; { yes: false } takes an early one back
//   PUT   /api/workspaces/:ws/reviews/:id/timeline  { seconds, clips?, light?, lines?, wave?, lufs?, peak?, footage? } (migration 060)
//   POST  /api/workspaces/:ws/reviews/:id/posted    { url? }
//   POST  /api/workspaces/:ws/reviews/:id/remove    take it down: the file is deleted
//   PATCH /api/workspaces/:ws/shoots/:id            { status?, consent?, clips?, labeled?, held?, save_to?, team_note? }
// A lead or member (viewers read):
//   GET   /api/workspaces/:ws/reviews
//   POST  /api/workspaces/:ws/reviews/:id/answer    { answer: approve | changes | no, note?, at_second? }
//   POST  /api/workspaces/:ws/reviews/:id/notes     { body, at_second? }
//   GET   /api/workspaces/:ws/shoots
//   POST  /api/workspaces/:ws/shoots                { name, source_url, releases, minors, shot_on?, notes? }
//   POST  /api/workspaces/:ws/shoots/:id/drop       call off your own, before it's cut
//   POST  /api/workspaces/:ws/shoots/:id/notes      { body }
//   GET   /api/workspaces/:ws/board
//   POST  /api/workspaces/:ws/board                 { board, kind, title, body?, link_url? }
//   PATCH /api/workspaces/:ws/board/:id             { …, status? }
//   POST  /api/workspaces/:ws/board/:id/notes       { body }
//   GET   /api/workspaces/:ws/learn                 the lessons, yours done or not
//   PUT   /api/workspaces/:ws/learn/:key            { body }: your turn
//
// Nothing here posts, sends or shares anything outside the room. Kyron's
// phone gets a count when a room sends footage or answers a video.

"use strict";

const crypto = require("crypto");
const { staffEmails } = require("../utils/staff");
const W = require("../utils/workspaces");
const U = require("../utils/workspace-studio");

const REVIEW_COLS = "id,workspace,title,caption,set_name,saved_to,version,replaces,object_key,status,room_yes_by,room_yes_at,cleared_by,cleared_at,posted_at,posted_url,removed_at,created_by,created_at,updated_at";
const SHOOT_COLS = "id,workspace,name,shot_on,source_url,notes,releases,minors,status,consent,clips,labeled,held,save_to,team_note,sent_by,created_at,updated_at";
const BOARD_COLS = "id,workspace,board,kind,title,body,link_url,status,created_by,created_at,updated_at";
const NOTE_COLS = "id,workspace,review_id,shoot_id,board_id,kind,answer,body,at_second,author,created_at";
const quoted = (t) => "“" + String(t).slice(0, 120) + "”";

module.exports = function mount(router, h) {
  const { loadWs, actor, ownerOnly, safe, fail, notSetUp, namesOf, who, record } = h;
  const now = () => new Date().toISOString();
  const isOwner = (req) => req.wsRole === "owner";

  // The room's switch. Off: only Kyron opens these tabs, to get them ready.
  function studio(req, res, next) {
    if (isOwner(req) || req.ws.studio_on === true) return next();
    return res.status(409).json({ error: "studio_off" });
  }
  const room = [loadWs, studio];
  const act = [loadWs, studio, actor];
  const kyron = [loadWs, ownerOnly];

  // One row of this room, or null after answering 404. An id from another
  // room is "not found", like one that never existed.
  async function rowOf(req, res, table, cols) {
    const id = String(req.params.id || "").toLowerCase();
    if (!U.idOk(id)) { res.status(404).json({ error: "not_found" }); return null; }
    const { data, error } = await req.sb.from(table).select(cols).eq("workspace", req.ws.slug).eq("id", id).maybeSingle();
    if (error) { fail(res, error, table); return null; }
    if (!data) { res.status(404).json({ error: "not_found" }); return null; }
    return data;
  }
  const addNote = (req, row) => req.sb.from("workspace_studio_notes").insert({ workspace: req.ws.slug, review_id: null, shoot_id: null, board_id: null, answer: null, body: null, at_second: null, author: W.emailOf(req), created_at: now(), ...row }).select(NOTE_COLS).single();
  // What happened, on the thing itself. A failure never stops the change it describes.
  async function event(req, key, id, body) {
    const { error } = await addNote(req, { [key]: id, kind: "event", body });
    if (error) console.warn("[workspaces] studio history:", error.message);
  }
  // The room's shared history (Home). While the Studio is off only Kyron sees
  // it, so getting it ready says nothing there.
  const log = (req, body) => (req.ws.studio_on === true ? record(req.sb, req.ws.slug, W.emailOf(req), body) : Promise.resolve());
  // The newest 1,000, oldest first.
  async function notesOn(req, key) {
    const { data, error } = await req.sb.from("workspace_studio_notes").select(NOTE_COLS).eq("workspace", req.ws.slug).not(key, "is", null).order("created_at", { ascending: false }).limit(1000);
    if (error) throw error;
    const names = await namesOf(req.sb, req.ws.slug);
    const by = new Map();
    for (const n of (data || []).reverse()) {
      if (!by.has(n[key])) by.set(n[key], []);
      by.get(n[key]).push({ ...U.viewNote(n), by: who(n.author, req, names) });
    }
    return { by, names };
  }
  // Kyron's phone: a count and a link, never the room's name or a word of it.
  function tell(title, one, many, n, tab, tag) {
    Promise.resolve()
      .then(() => router.notify([...staffEmails()], { title, body: n === 1 ? one : many.replace("%n", n), url: "/admin/workspace.html?tab=" + tab, tag }))
      .catch((e) => console.warn("[workspaces] studio push:", e && e.message));
  }
  const countOf = async (sb, table, status) => {
    const { data } = await sb.from(table).select("id").eq("status", status);
    return (data || []).length || 1;
  };

  // ── Kyron: the switch ────────────────────────────────────────────────
  router.patch("/:ws/studio", ...kyron, safe(async (req, res) => {
    const on = req.body && req.body.on;
    if (typeof on !== "boolean") return res.status(400).json({ error: "invalid_switch" });
    const { error } = await req.sb.from("workspaces").update({ studio_on: on, updated_at: now() }).eq("slug", req.ws.slug);
    if (error) {
      if (error.code === "42703" || /studio_on/.test(String(error.message || ""))) return res.status(503).json({ error: "studio_not_set_up" });
      return fail(res, error, "studio_switch");
    }
    await record(req.sb, req.ws.slug, W.emailOf(req), on ? "Turned the Studio on: Review, Footage drop, Creative board and Learn." : "Turned the Studio off in this room.");
    res.json({ studio_on: on });
  }));

  // ── Review ───────────────────────────────────────────────────────────
  // Watch links for these videos: private, and they run out in an hour.
  async function watchLinks(sb, rows) {
    const keys = rows.map((r) => r.object_key).filter(Boolean);
    if (!keys.length || !sb.storage) return new Map();
    const { data, error } = await sb.storage.from(U.BUCKET).createSignedUrls(keys, U.URL_SECONDS);
    if (error) { console.warn("[workspaces] watch links:", error.message); return new Map(); }
    return new Map((data || []).filter((x) => x && x.signedUrl).map((x) => [x.path, x.signedUrl]));
  }
  // The timelines (060), apart from the rest so a room opens without them.
  async function timelines(req) {
    const { data, error } = await req.sb.from("workspace_reviews").select("id,timeline").eq("workspace", req.ws.slug).not("timeline", "is", null).limit(200);
    if (error) { if (error.code !== "42703" && !/timeline/.test(String(error.message || ""))) console.warn("[workspaces] timelines:", error.message); return new Map(); }
    return new Map((data || []).map((x) => [x.id, x.timeline]));
  }
  router.get("/:ws/reviews", ...room, safe(async (req, res) => {
    const { data, error } = await req.sb.from("workspace_reviews").select(REVIEW_COLS).eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(200);
    if (error) return fail(res, error, "reviews");
    const rows = data || [];
    const [links, notes, lines] = await Promise.all([watchLinks(req.sb, rows.filter((r) => r.status !== "replaced")), notesOn(req, "review_id"), timelines(req)]);
    res.json({
      reviews: rows.map((r) => ({ ...U.viewReview(r, links.get(r.object_key), lines.get(r.id)), room_yes_by: who(r.room_yes_by, req, notes.names), notes: notes.by.get(r.id) || [] })),
      can_act: W.canAct(req.wsRole), owner: isOwner(req), max_mb: U.maxMb(),
    });
  }));
  router.post("/:ws/reviews/upload", ...kyron, safe(async (req, res) => {
    const bytes = Number(req.body && req.body.bytes);
    if (!Number.isInteger(bytes) || bytes <= 0) return res.status(400).json({ error: "pick_a_video" });
    if (bytes > U.maxMb() * 1024 * 1024) return res.status(400).json({ error: "video_too_big", max_mb: U.maxMb() });
    if (!req.sb.storage) return res.status(503).json({ error: "storage_unavailable" });
    const id = crypto.randomUUID();
    const { data, error } = await req.sb.storage.from(U.BUCKET).createSignedUploadUrl(U.videoKey(req.ws.slug, id));
    if (error || !data) {
      console.error("[workspaces] signed upload failed:", error && error.message);
      return res.status(503).json({ error: "storage_unavailable" });
    }
    res.json({ id, signed_url: data.signedUrl, content_type: "video/mp4" });
  }));
  router.post("/:ws/reviews", ...kyron, safe(async (req, res) => {
    const sb = req.sb, slug = req.ws.slug, me = W.emailOf(req);
    const id = String((req.body && req.body.id) || "").toLowerCase();
    if (!U.idOk(id)) return res.status(400).json({ error: "pick_a_video" });
    if (!sb.storage) return res.status(503).json({ error: "storage_unavailable" });
    const key = U.videoKey(slug, id), store = sb.storage.from(U.BUCKET);
    // The id names the file. If a video already has it, that file is theirs.
    const { data: taken, error: e0 } = await sb.from("workspace_reviews").select("id").eq("id", id).maybeSingle();
    if (e0) return fail(res, e0, "review_id");
    if (taken) return res.status(409).json({ error: "already_added" });
    // Anything refused from here on takes its uploaded file with it.
    const refuse = async (status, body) => { await store.remove([key]).catch(() => {}); return res.status(status).json(body); };
    const input = U.reviewInput(req.body);
    if (input.error) return refuse(400, { error: input.error, ...(input.words ? { words: input.words } : {}) });
    const v = input.value;
    const { data: file, error: gone } = await store.info(key);
    if (gone || !file) return res.status(409).json({ error: "not_uploaded" });
    const bytes = Number(file.size) || null;
    if (bytes && bytes > U.maxMb() * 1024 * 1024) return refuse(400, { error: "video_too_big", max_mb: U.maxMb() });
    let old = null;
    if (v.replaces) {
      const { data, error } = await sb.from("workspace_reviews").select(REVIEW_COLS).eq("workspace", slug).eq("id", v.replaces).maybeSingle();
      if (error) return fail(res, error, "review_old");
      if (!data) return refuse(404, { error: "not_found" });
      if (!["review", "approved", "changes", "no", "cleared"].includes(data.status)) return refuse(409, { error: "cant_replace" });
      old = data;
    }
    const at = now();
    const { data, error } = await sb.from("workspace_reviews").insert({ id, workspace: slug, title: v.title, caption: v.caption, set_name: v.set_name || (old && old.set_name) || null, saved_to: v.saved_to || (old && old.saved_to) || null, version: old ? old.version + 1 : 1, replaces: old ? old.id : null, object_key: key, bytes, consent_ok: true, status: "review", created_by: me, created_at: at, updated_at: at }).select(REVIEW_COLS).single();
    if (error) {
      if (error.code === "23505") return refuse(409, { error: "cant_replace" });
      return fail(res, error, "review_add");
    }
    if (old) {
      const { error: e2 } = await sb.from("workspace_reviews").update({ status: "replaced", updated_at: at }).eq("id", old.id).eq("workspace", slug);
      if (e2) return fail(res, e2, "review_replace");
    }
    await event(req, "review_id", id, old ? "Added version " + data.version + "." : "Added this video.");
    await log(req, (old ? "Added version " + data.version + " of " : "Added a video to review: ") + quoted(data.title));
    res.status(201).json({ review: { ...U.viewReview(data), notes: [] } });
  }));

  // Move a video on, only from the state it was read in: two answers at once
  // can't both land.
  async function move(req, res, r, patch) {
    const { data, error } = await req.sb.from("workspace_reviews").update({ ...patch, updated_at: now() }).eq("id", r.id).eq("workspace", req.ws.slug).eq("status", r.status).select(REVIEW_COLS);
    if (error) { fail(res, error, "review_move"); return null; }
    if (!data || !data.length) { res.status(409).json({ error: "just_changed" }); return null; }
    return data[0];
  }
  router.post("/:ws/reviews/:id/answer", ...act, safe(async (req, res) => {
    const input = U.answerInput(req.body, isOwner(req));
    if (input.error) return res.status(400).json({ error: input.error });
    const r = await rowOf(req, res, "workspace_reviews", REVIEW_COLS);
    if (!r) return;
    if (!U.ANSWERABLE.includes(r.status)) return res.status(409).json({ error: r.status === "posted" ? "already_posted" : "not_open" });
    const { answer, note, at_second } = input.value, me = W.emailOf(req);
    // Already cleared, and yes again: nothing to undo.
    if (answer === "approve" && ["approved", "cleared"].includes(r.status)) return res.json({ review: U.viewReview(r) });
    const yes = answer === "approve";
    // Kyron may have said yes to this version first: then this one is the second.
    const both = yes && r.status === "review" && !!r.cleared_at;
    const done = await move(req, res, r, { status: both ? "cleared" : U.ANSWERS[answer], room_yes_by: yes ? me : null, room_yes_at: yes ? now() : null, ...(both ? {} : { cleared_by: null, cleared_at: null }) });
    if (!done) return;
    const { error } = await addNote(req, { review_id: r.id, kind: "answer", answer, body: note, at_second });
    if (error) return fail(res, error, "review_answer");
    await log(req, ({ approve: "Approved ", changes: "Asked for changes on ", no: "Said no to " }[answer]) + quoted(r.title) + (both ? ". It's cleared to post." : yes ? ". It waits for Kyron's yes." : "."));
    if (!isOwner(req)) {
      if (both) tell("A video has both yeses", "1 video is cleared to post.", "%n videos are cleared to post.", await countOf(req.sb, "workspace_reviews", "cleared"), "review", "workspace-reviews");
      else if (yes) tell("A campaign room approved a video", "1 video is waiting for your yes.", "%n videos are waiting for your yes.", await countOf(req.sb, "workspace_reviews", "approved"), "review", "workspace-reviews");
      else tell("A campaign room answered a video", "1 video has an answer to read.", "%n videos have an answer to read.", answer === "changes" ? await countOf(req.sb, "workspace_reviews", "changes") : 1, "review", "workspace-reviews");
    }
    res.json({ review: U.viewReview(done) });
  }));
  router.post("/:ws/reviews/:id/clear", ...kyron, safe(async (req, res) => {
    const r = await rowOf(req, res, "workspace_reviews", REVIEW_COLS);
    if (!r) return;
    if (r.status === "cleared" && !(req.body && req.body.yes === false)) return res.json({ review: U.viewReview(r) });
    if (!["review", "approved", "changes", "no"].includes(r.status)) return res.status(409).json({ error: r.status === "posted" ? "already_posted" : "not_open" });
    if (req.body && req.body.yes === false) {
      // Only an early yes is taken back here; after both, it's an answer.
      if (r.status !== "review" || !r.cleared_at) return res.status(409).json({ error: "not_open" });
      const back = await move(req, res, r, { cleared_by: null, cleared_at: null });
      if (!back) return;
      await event(req, "review_id", r.id, "Kyron took back his yes.");
      return res.json({ review: U.viewReview(back) });
    }
    if (r.status === "review" && r.cleared_at) return res.json({ review: U.viewReview(r) });
    // Before the room's yes, Kyron's is kept and the video waits on the room;
    // its yes, the second one, clears it. After a no or a change, his yes
    // opens this version to the room again.
    const done = await move(req, res, r, { status: r.status === "approved" ? "cleared" : "review", cleared_by: W.emailOf(req), cleared_at: now() });
    if (!done) return;
    const { error } = await addNote(req, { review_id: r.id, kind: "answer", answer: "clear" });
    if (error) return fail(res, error, "review_clear");
    await log(req, "Said yes to post " + quoted(r.title) + (done.status === "review" ? ". It waits for the room's yes." : "."));
    res.json({ review: U.viewReview(done) });
  }));
  router.put("/:ws/reviews/:id/timeline", ...kyron, safe(async (req, res) => {
    const input = U.timelineInput(req.body);
    if (input.error) return res.status(400).json({ error: input.error });
    const r = await rowOf(req, res, "workspace_reviews", REVIEW_COLS);
    if (!r) return;
    const { error } = await req.sb.from("workspace_reviews").update({ timeline: input.value }).eq("id", r.id).eq("workspace", req.ws.slug);
    if (error) {
      if (error.code === "42703" || error.code === "PGRST204" || /timeline/.test(String(error.message || ""))) return res.status(503).json({ error: "timeline_not_set_up" });
      return fail(res, error, "review_timeline");
    }
    res.json({ timeline: input.value });
  }));
  router.post("/:ws/reviews/:id/posted", ...kyron, safe(async (req, res) => {
    const raw = req.body && req.body.url, url = raw ? U.httpsUrl(raw) : null;
    if (raw && !url) return res.status(400).json({ error: "invalid_link" });
    const r = await rowOf(req, res, "workspace_reviews", REVIEW_COLS);
    if (!r) return;
    if (r.status !== "cleared") return res.status(409).json({ error: "two_yeses" });
    const done = await move(req, res, r, { status: "posted", posted_at: now(), posted_url: url });
    if (!done) return;
    await event(req, "review_id", r.id, "Marked posted.");
    await log(req, "Marked posted: " + quoted(r.title));
    res.json({ review: U.viewReview(done) });
  }));
  // Take it down, with every earlier version of it: whoever is in this one is
  // in those. The files are deleted; the rows and their history stay.
  router.post("/:ws/reviews/:id/remove", ...kyron, safe(async (req, res) => {
    const r = await rowOf(req, res, "workspace_reviews", REVIEW_COLS);
    if (!r) return;
    const { data: all, error } = await req.sb.from("workspace_reviews").select(REVIEW_COLS).eq("workspace", req.ws.slug).limit(1000);
    if (error) return fail(res, error, "review_chain");
    const byId = new Map((all || []).map((x) => [x.id, x])), newer = new Map((all || []).filter((x) => x.replaces).map((x) => [x.replaces, x]));
    let top = r;
    while (newer.has(top.id)) top = newer.get(top.id);
    const chain = [];
    for (let x = top; x && chain.length < 100; x = x.replaces ? byId.get(x.replaces) : null) if (x.status !== "removed") chain.push(x);
    if (!chain.length) return res.json({ removed: 0 });
    const wasPosted = chain.some((x) => x.status === "posted");
    if (!req.sb.storage) return res.status(503).json({ error: "storage_unavailable" });
    const { error: e1 } = await req.sb.storage.from(U.BUCKET).remove(chain.map((x) => x.object_key).filter(Boolean));
    if (e1) { console.error("[workspaces] take down:", e1.message); return res.status(503).json({ error: "take_down_failed" }); }
    const at = now();
    const { error: e2 } = await req.sb.from("workspace_reviews").update({ status: "removed", object_key: null, removed_at: at, updated_at: at }).eq("workspace", req.ws.slug).in("id", chain.map((x) => x.id));
    if (e2) return fail(res, e2, "review_remove");
    await event(req, "review_id", top.id, "Taken down. The file is deleted.");
    await log(req, "Took down " + quoted(top.title) + ".");
    res.json({ removed: chain.length, was_posted: wasPosted });
  }));

  // ── Footage drop ─────────────────────────────────────────────────────
  router.get("/:ws/shoots", ...room, safe(async (req, res) => {
    const { data, error } = await req.sb.from("workspace_shoots").select(SHOOT_COLS).eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(200);
    if (error) return fail(res, error, "shoots");
    const notes = await notesOn(req, "shoot_id");
    const me = W.emailOf(req);
    res.json({
      shoots: (data || []).map((s) => ({ ...U.viewShoot(s), by: who(s.sent_by, req, notes.names), mine: s.sent_by === me, notes_list: notes.by.get(s.id) || [] })),
      words: { status: U.SHOOT_STATUS, consent: U.CONSENT, releases: U.RELEASES, minors: U.MINORS },
      can_act: W.canAct(req.wsRole), owner: isOwner(req),
    });
  }));
  router.post("/:ws/shoots", ...act, safe(async (req, res) => {
    const input = U.shootInput(req.body);
    if (input.error) return res.status(400).json({ error: input.error });
    const at = now(), me = W.emailOf(req);
    const { data, error } = await req.sb.from("workspace_shoots").insert({ ...input.value, workspace: req.ws.slug, status: "sent", consent: "not_checked", sent_by: me, created_at: at, updated_at: at }).select(SHOOT_COLS).single();
    if (error) return fail(res, error, "shoot_add");
    await log(req, "Sent footage: " + quoted(data.name));
    if (!isOwner(req)) tell("A campaign room sent footage", "1 shoot is waiting to be picked up.", "%n shoots are waiting to be picked up.", await countOf(req.sb, "workspace_shoots", "sent"), "footage", "workspace-shoots");
    res.status(201).json({ shoot: { ...U.viewShoot(data), by: "You", mine: true, notes_list: [] } });
  }));
  router.patch("/:ws/shoots/:id", ...kyron, safe(async (req, res) => {
    const s = await rowOf(req, res, "workspace_shoots", SHOOT_COLS);
    if (!s) return;
    const input = U.shootPatch(req.body, s);
    if (input.error) return res.status(400).json({ error: input.error });
    const { data, error } = await req.sb.from("workspace_shoots").update({ ...input.value, updated_at: now() }).eq("id", s.id).eq("workspace", req.ws.slug).select(SHOOT_COLS);
    if (error) return fail(res, error, "shoot_update");
    const v = input.value, said = [];
    if (v.status && v.status !== s.status) said.push(U.SHOOT_STATUS[v.status]);
    if (v.consent && v.consent !== s.consent) said.push(U.CONSENT[v.consent]);
    if (said.length) {
      await event(req, "shoot_id", s.id, said.join(". ") + ".");
      await log(req, quoted(s.name) + ": " + said.join(". ") + ".");
    }
    res.json({ shoot: U.viewShoot(data[0]) });
  }));
  router.post("/:ws/shoots/:id/drop", ...act, safe(async (req, res) => {
    const s = await rowOf(req, res, "workspace_shoots", SHOOT_COLS);
    if (!s) return;
    if (!isOwner(req) && s.sent_by !== W.emailOf(req)) return res.status(403).json({ error: "not_your_shoot" });
    if (!["sent", "received", "labeled"].includes(s.status)) return res.status(409).json({ error: "already_cutting" });
    const { data, error } = await req.sb.from("workspace_shoots").update({ status: "dropped", updated_at: now() }).eq("id", s.id).eq("workspace", req.ws.slug).eq("status", s.status).select(SHOOT_COLS);
    if (error) return fail(res, error, "shoot_drop");
    if (!data || !data.length) return res.status(409).json({ error: "just_changed" });
    await event(req, "shoot_id", s.id, "Called off.");
    await log(req, "Called off the shoot " + quoted(s.name) + ".");
    res.json({ shoot: U.viewShoot(data[0]) });
  }));

  // ── Creative board ───────────────────────────────────────────────────
  router.get("/:ws/board", ...room, safe(async (req, res) => {
    const { data, error } = await req.sb.from("workspace_board_items").select(BOARD_COLS).eq("workspace", req.ws.slug).order("created_at", { ascending: false }).limit(500);
    if (error) return fail(res, error, "board");
    const notes = await notesOn(req, "board_id");
    const me = W.emailOf(req);
    res.json({
      items: (data || []).reverse().map((i) => ({ ...U.viewBoardItem(i), by: who(i.created_by, req, notes.names), mine: i.created_by === me, notes: notes.by.get(i.id) || [] })),
      kinds: U.BOARD_KINDS, can_act: W.canAct(req.wsRole), owner: isOwner(req),
    });
  }));
  router.post("/:ws/board", ...act, safe(async (req, res) => {
    const input = U.boardInput(req.body);
    if (input.error) return res.status(400).json({ error: input.error });
    const at = now(), me = W.emailOf(req);
    const { data, error } = await req.sb.from("workspace_board_items").insert({ ...input.value, workspace: req.ws.slug, status: "open", created_by: me, created_at: at, updated_at: at }).select(BOARD_COLS).single();
    if (error) return fail(res, error, "board_add");
    await log(req, "Added to the board " + quoted(data.board) + ": " + quoted(data.title));
    res.status(201).json({ item: { ...U.viewBoardItem(data), by: "You", mine: true, notes: [] } });
  }));
  router.patch("/:ws/board/:id", ...act, safe(async (req, res) => {
    const input = U.boardInput(req.body, { partial: true });
    if (input.error) return res.status(400).json({ error: input.error });
    if (!Object.keys(input.value).length) return res.status(400).json({ error: "nothing_to_change" });
    const i = await rowOf(req, res, "workspace_board_items", BOARD_COLS);
    if (!i) return;
    // Anyone acting can tick a shot. The words, and dropping it, belong to
    // whoever added it, or Kyron.
    const v = input.value, ticksOnly = Object.keys(v).length === 1 && ["open", "done"].includes(v.status) && i.status !== "dropped";
    if (!ticksOnly && !isOwner(req) && i.created_by !== W.emailOf(req)) return res.status(403).json({ error: "not_your_item" });
    const { data, error } = await req.sb.from("workspace_board_items").update({ ...v, updated_at: now() }).eq("id", i.id).eq("workspace", req.ws.slug).select(BOARD_COLS);
    if (error) return fail(res, error, "board_update");
    if (v.status && v.status !== i.status) await event(req, "board_id", i.id, { open: "Put back.", done: "Got it.", dropped: "Dropped." }[v.status]);
    res.json({ item: U.viewBoardItem(data[0]) });
  }));

  // Notes on a video, a shoot or a board item.
  for (const [path, table, cols, key] of [["reviews", "workspace_reviews", REVIEW_COLS, "review_id"], ["shoots", "workspace_shoots", SHOOT_COLS, "shoot_id"], ["board", "workspace_board_items", BOARD_COLS, "board_id"]]) {
    router.post("/:ws/" + path + "/:id/notes", ...act, safe(async (req, res) => {
      const input = U.noteInput(req.body, { video: key === "review_id" });
      if (input.error) return res.status(400).json({ error: input.error });
      const row = await rowOf(req, res, table, cols);
      if (!row) return;
      const { data, error } = await addNote(req, { [key]: row.id, kind: "note", ...input.value });
      if (error) return fail(res, error, "studio_note");
      res.status(201).json({ note: { ...U.viewNote(data), by: "You" } });
    }));
  }

  // ── Learn ────────────────────────────────────────────────────────────
  // A "do" lesson is done when this person has done it in the room.
  async function didIt(req) {
    const me = W.emailOf(req), slug = req.ws.slug;
    const [s, n] = await Promise.all([
      req.sb.from("workspace_shoots").select("id").eq("workspace", slug).eq("sent_by", me).limit(1),
      req.sb.from("workspace_studio_notes").select("id").eq("workspace", slug).eq("author", me).not("at_second", "is", null).limit(1),
    ]);
    if (s.error || n.error) throw s.error || n.error;
    return { sent_shoot: (s.data || []).length > 0, timed_note: (n.data || []).length > 0 };
  }
  router.get("/:ws/learn", ...room, safe(async (req, res) => {
    const sb = req.sb, slug = req.ws.slug, me = W.emailOf(req);
    const [work, did, shoots, reviews] = await Promise.all([
      sb.from("workspace_lessons").select("lesson,email,body,updated_at").eq("workspace", slug).order("updated_at", { ascending: false }).limit(500),
      didIt(req),
      sb.from("workspace_shoots").select("status").eq("workspace", slug).limit(1000),
      sb.from("workspace_reviews").select("status").eq("workspace", slug).limit(1000),
    ]);
    for (const r of [work, shoots, reviews]) if (r.error) return fail(res, r.error, "learn");
    const names = await namesOf(sb, slug);
    const n = (list, ...st) => (list.data || []).filter((x) => st.includes(x.status)).length;
    res.json({
      lessons: U.LESSONS.map((l) => {
        const mine = (work.data || []).find((w) => w.lesson === l.key && w.email === me) || null;
        return {
          key: l.key, title: l.title, minutes: l.minutes, why: l.why, steps: l.steps, turn: { kind: l.turn.kind, ask: l.turn.ask, tab: l.turn.tab || null },
          done: l.turn.kind === "do" ? !!did[l.turn.check] : !!mine,
          answer: mine ? mine.body : null,
          // Kyron reads everyone's work; everyone else sees their own.
          team: isOwner(req) ? (work.data || []).filter((w) => w.lesson === l.key && w.email !== me).map((w) => ({ by: who(w.email, req, names), body: w.body, at: w.updated_at })) : [],
        };
      }),
      // What happens to footage here, and how much is at each step now.
      path: [
        { step: "You send a shoot", now: n(shoots, "sent"), side: "room" },
        { step: "Clips are labeled and consent is checked", now: n(shoots, "received", "labeled"), side: "kyron" },
        { step: "It's cut, in your look", now: n(shoots, "cutting"), side: "kyron" },
        { step: "You watch it and answer", now: n(reviews, "review"), side: "room" },
        { step: "Kyron says yes", now: n(reviews, "approved"), side: "kyron" },
        { step: "Ready to post", now: n(reviews, "cleared"), side: "kyron" },
      ],
      can_act: W.canAct(req.wsRole), owner: isOwner(req),
    });
  }));
  router.put("/:ws/learn/:key", ...act, safe(async (req, res) => {
    const input = U.lessonInput(req.params.key, req.body);
    if (input.error) return res.status(input.error === "not_found" ? 404 : 400).json({ error: input.error, ...(input.words ? { words: input.words } : {}) });
    const { error } = await req.sb.from("workspace_lessons").upsert({ workspace: req.ws.slug, lesson: input.value.lesson, email: W.emailOf(req), body: input.value.body, updated_at: now() }, { onConflict: "workspace,lesson,email" });
    if (error) return fail(res, error, "lesson_save");
    res.json({ saved: true, body: input.value.body });
  }));

  // For Home and the tab counts: is it set up, is it on, what waits on whom.
  async function overview(req) {
    const sb = req.sb, slug = req.ws.slug, off = { ready: false, on: false };
    const show = isOwner(req) || req.ws.studio_on === true;
    const { data: r, error } = await sb.from("workspace_reviews").select("status,cleared_at").eq("workspace", slug).in("status", ["review", "approved", "cleared", "changes"]);
    if (error) { if (notSetUp(error)) return off; throw error; }
    if (!show) return off;
    const { data: s, error: e2 } = await sb.from("workspace_shoots").select("status").eq("workspace", slug).in("status", ["sent", "received", "labeled", "cutting"]);
    if (e2) { if (notSetUp(e2)) return off; throw e2; }
    const n = (list, st) => (list || []).filter((x) => x.status === st).length;
    // What waits on the person asking: Kyron's yes can come first.
    const yours = isOwner(req) ? n(r, "approved") + (r || []).filter((x) => x.status === "review" && !x.cleared_at).length : W.canAct(req.wsRole) ? n(r, "review") : 0;
    return { ready: true, on: req.ws.studio_on === true, yours, review: n(r, "review"), approved: n(r, "approved"), cleared: n(r, "cleared"), changes: n(r, "changes"), sent: n(s, "sent"), shoots: (s || []).length };
  }
  return { overview };
};
