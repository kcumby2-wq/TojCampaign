// One-time move of the Action Queue from the Claude artifact into the site's
// database (migration 047). Reads an export of the artifact's collections and
// prints SQL to run once against Supabase:
//
//   node scripts/import-action-queue.js export.json > import.sql
//
// The export is { queue: [{id, data}], log: [{id, data}], brief: {...},
// settings: {...} }, as the artifact's database tools list them. Keep it out of
// this repository: it holds Kyron's business items.
//
// Items keep their ASK numbers. Items from the Pylon Pipedrive agent, or
// pointing into Pipedrive, stay behind: Pylon's club records don't leave
// Pylon's CRM. Re-running is safe:
// an item or setting already there is left as it is.

const fs = require("fs");

const LIMITS = { title: 300, detail: 4000, action: 2000, draft: 20000, area: 60, kind: 60, money: 60, source: 1000, draft_type: 120, approve_label: 60, decided_by: 200, note: 2000, result: 4000, created_by: 120, headline: 600, what: 2000 };
const STATUSES = new Set(["waiting", "approved", "declined", "done", "held", "failed"]);
const LOG_DAYS = 14;

const lit = (v) => (v == null ? "null" : "'" + String(v).replace(/'/g, "''") + "'");
const text = (v, key) => {
  if (v == null || v === "") return null;
  const s = String(v);
  return LIMITS[key] && s.length > LIMITS[key] ? s.slice(0, LIMITS[key] - 1) + "…" : s;
};
const isoOrNull = (v) => (typeof v === "string" && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const bool = (v) => (v === true ? "true" : v === false ? "false" : "null");

function fromPylonCrm(d) {
  return [d.source, d.note, d.createdBy, d.created_by].some((v) => typeof v === "string" && /pipedrive/i.test(v));
}

function askNumber(doc) {
  const m = String((doc.data && doc.data.ask) || doc.id || "").match(/(\d+)$/);
  return m ? Number(m[1]) : null;
}

function itemSql(doc) {
  const d = doc.data || {};
  const id = askNumber(doc);
  if (!id || !d.title) return { skip: "no number or title" };
  if (fromPylonCrm(d)) return { skip: "Pylon CRM" };
  let status = STATUSES.has(d.status) ? d.status : "waiting";
  let decidedAt = isoOrNull(d.decidedAt);
  let decidedBy = text(d.decidedBy, "decided_by");
  if (status === "waiting") { decidedAt = null; decidedBy = null; }
  else if (decidedAt && !decidedBy) decidedBy = "unknown";
  else if (!decidedAt && decidedBy) decidedAt = isoOrNull(d.created) || new Date().toISOString();
  let note = text(d.note, "note");
  let due = null;
  if (d.due != null && d.due !== "") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(d.due))) due = String(d.due);
    else note = text((note ? note + " " : "") + "Due: " + d.due, "note");
  }
  const cols = {
    id, title: text(d.title, "title"), detail: text(d.detail, "detail"), action: text(d.action, "action"), draft: text(d.draft, "draft"),
    area: text(d.area, "area") || "Company", kind: text(d.kind, "kind"), mode: d.mode === "always" ? "always" : "ask",
    chat_yes: !!d.chatYes, undoable: d.undoable, money: text(d.money, "money"), minor: !!d.minor, due,
    source: text(d.source, "source"), draft_type: text(d.draftType, "draft_type"), approve_label: text(d.approveLabel, "approve_label"),
    status, decided_at: decidedAt, decided_by: decidedBy, note, result: text(d.result, "result"), result_at: isoOrNull(d.resultAt),
    created_by: "artifact import", created_at: isoOrNull(d.created) || new Date().toISOString(),
  };
  const vals = Object.entries(cols).map(([k, v]) => (["chat_yes", "minor", "undoable"].includes(k) ? bool(v) : k === "id" ? String(v) : lit(v)));
  return { sql: `insert into public.action_queue (${Object.keys(cols).join(", ")}) values (${vals.join(", ")}) on conflict (id) do nothing;` };
}

function toSql(exp, now = new Date()) {
  const out = ["-- Action Queue import from the Claude artifact (scripts/import-action-queue.js)", "begin;"];
  const skipped = [];
  let n = 0;
  for (const doc of exp.queue || []) {
    const r = itemSql(doc);
    if (r.skip) { skipped.push(`${doc.id}: ${r.skip}`); continue; }
    out.push(r.sql);
    n += 1;
  }
  out.push("select setval(pg_get_serial_sequence('public.action_queue', 'id'), greatest((select coalesce(max(id), 1) from public.action_queue), 1));");

  const since = new Date(now.getTime() - LOG_DAYS * 864e5).toISOString().slice(0, 10);
  let logs = 0;
  for (const doc of exp.log || []) {
    const d = doc.data || {};
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || doc.id)) ? String(d.date || doc.id) : null;
    if (!day || day < since) continue;
    for (const e of Array.isArray(d.entries) ? d.entries : []) {
      const what = text(e && e.what, "what");
      if (!what || fromPylonCrm(e)) continue;
      const at = lit(isoOrNull(e.at) || day + "T12:00:00Z");
      out.push(`insert into public.action_log (day, at, area, what, created_by) select ${lit(day)}, ${at}, ${lit(text(e.area, "area") || "Company")}, ${lit(what)}, 'artifact import' where not exists (select 1 from public.action_log where at = ${at} and what = ${lit(what)});`);
      logs += 1;
    }
  }

  const b = exp.brief;
  if (b && (b.headline || Array.isArray(b.lines))) {
    const runs = new Set(["morning", "evening", "friday"]);
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 40).map((l) => ({ area: l && l.area ? String(l.area) : undefined, text: String((l && l.text) || ""), tone: l && l.tone ? String(l.tone) : "info" }));
    const at = lit(isoOrNull(b.at) || now.toISOString());
    out.push(`insert into public.action_briefs (run, at, headline, lines) select ${lit(runs.has(b.run) ? b.run : "other")}, ${at}, ${lit(text(b.headline, "headline"))}, ${lit(JSON.stringify(lines))}::jsonb where not exists (select 1 from public.action_briefs where at = ${at});`);
  }

  if (exp.settings && typeof exp.settings === "object" && !Array.isArray(exp.settings)) {
    out.push(`insert into public.action_settings (key, value, updated_by) values ('autonomy', ${lit(JSON.stringify(exp.settings))}::jsonb, 'artifact import') on conflict (key) do nothing;`);
  }
  out.push("commit;");
  out.push(`-- ${n} items, ${logs} log entries${skipped.length ? "; left behind: " + skipped.join("; ") : ""}`);
  return { sql: out.join("\n") + "\n", items: n, logs, skipped };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error("usage: node scripts/import-action-queue.js export.json > import.sql"); process.exit(2); }
  const r = toSql(JSON.parse(fs.readFileSync(file, "utf8")));
  process.stdout.write(r.sql);
  console.error(`${r.items} items, ${r.logs} log entries, ${r.skipped.length} left behind`);
}

module.exports = { toSql, itemSql };
