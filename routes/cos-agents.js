// The Agents room (migration 051; the rules are in utils/cos-agents.js, the
// screens in public/app/agents.js, the sync in docs/cos-agents.md). Staff
// only, like the Action Queue: it lists what every agent may do alone.
//
//   GET /api/cos-agents        every agent, the ones needing you first
//   GET /api/cos-agents/:id    one agent
//
// Read only. The "Agents room sync" scheduled task writes the rows.

"use strict";

const express = require("express");
const A = require("../utils/cos-agents");
const { requireStaff } = require("../utils/staff");
const { getSupabase } = require("../utils/supabase");

const router = express.Router();
router.use(requireStaff);

const COLS = "id,kind,name,area,schedule,job,alone,asks,never,state,notifies,last_run_at,last_status,next_run_at,open_href,synced_at,fails";
const notSetUp = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table|schema cache/i.test(String(e.message || "")));
const safe = (fn) => (req, res, next) =>
  Promise.resolve().then(() => fn(req, res, next)).catch((e) => {
    console.error("[cos-agents] handler failed:", e && e.message);
    if (!res.headersSent) res.status(500).json({ error: "server_error" });
  });

router.get("/", safe(async (req, res) => {
  const sb = getSupabase();
  if (!sb) return res.status(503).json({ error: "supabase_unavailable" });
  const { data, error } = await sb.from("cos_agents").select(COLS).limit(500);
  if (error) {
    if (notSetUp(error)) return res.json({ set_up: false });
    throw new Error(error.message);
  }
  res.json(Object.assign({ set_up: true, now: new Date().toISOString() }, A.view(data, new Date())));
}));

router.get("/:id", safe(async (req, res) => {
  const id = String(req.params.id || "");
  if (!/^(trig_[A-Za-z0-9]{8,40}|console:[a-z0-9-]{2,40})$/.test(id)) return res.status(400).json({ error: "bad_id" });
  const sb = getSupabase();
  if (!sb) return res.status(503).json({ error: "supabase_unavailable" });
  const { data, error } = await sb.from("cos_agents").select(COLS).eq("id", id).maybeSingle();
  if (error) {
    if (notSetUp(error)) return res.json({ set_up: false });
    throw new Error(error.message);
  }
  if (!data) return res.status(404).json({ error: "not_found" });
  res.json({ set_up: true, agent: A.viewAgent(data, new Date()) });
}));

module.exports = router;
