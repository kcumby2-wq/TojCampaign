// Embeddings + ingest pipeline (Agentic RAG).
//
// Uses Voyage AI voyage-3 (1024 dims — matches migration 004). Anthropic's
// recommended embeddings partner. Requires VOYAGE_API_KEY in env. Free tier
// includes 50M tokens — no card required.
//
// Public API:
//   embed(texts, {inputType})    → Promise<number[][]>
//        inputType: "document" (default, for ingest) | "query" (for retrieve)
//   chunkText(str, wordsPerChunk?, overlapWords?) → string[]
//   ingestClientDocument(sb, {   → Promise<{ok, document_id, chunks}>
//     client_id, source_type, source_ref, title, content, metadata
//   })
//   ingestOnce(sb, doc)          → the same, or { ok: false, error: "already_added" }
//
// Nothing a public form sends is ingested by itself. Staff add it, with
// ingestOnce (routes/intake.js, routes/onboarding.js). Database and Voyage
// failures come back as { ok: false }, never thrown.

const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";
const MODEL = "voyage-3";
const EMBED_DIM = 1024;

async function embed(texts, opts = {}) {
  const key = process.env.VOYAGE_API_KEY;
  if (!key) throw new Error("VOYAGE_API_KEY not set");
  const input = Array.isArray(texts) ? texts : [texts];
  const input_type = opts.inputType === "query" ? "query" : "document";
  const res = await fetch(VOYAGE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ model: MODEL, input, input_type }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Voyage embed ${res.status}: ${body.slice(0, 200)}`);
  }
  const json = await res.json();
  return json.data.map((d) => d.embedding);
}

function chunkText(str, wordsPerChunk = 400, overlapWords = 50) {
  const words = String(str || "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks = [];
  const stride = Math.max(1, wordsPerChunk - overlapWords);
  for (let i = 0; i < words.length; i += stride) {
    chunks.push(words.slice(i, i + wordsPerChunk).join(" "));
    if (i + wordsPerChunk >= words.length) break;
  }
  return chunks;
}

// Flatten an intake payload into searchable prose so the transcript agent
// can retrieve "what did they say about pricing?" without knowing the schema.
// opts.omit (a RegExp) drops matching keys, e.g. /^contact_/ keeps how to
// reach someone out of the agent RAG.
function payloadToProse(payload, opts = {}) {
  if (!payload || typeof payload !== "object") return "";
  const omit = opts.omit instanceof RegExp ? opts.omit : null;
  const lines = [];
  for (const [k, v] of Object.entries(payload)) {
    if (omit && omit.test(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    const label = k.replace(/_/g, " ");
    if (typeof v === "object") {
      lines.push(`${label}: ${JSON.stringify(v)}`);
    } else {
      lines.push(`${label}: ${v}`);
    }
  }
  return lines.join("\n");
}

async function ingestClientDocument(sb, doc) {
  if (!sb) return { ok: false, error: "no_supabase" };
  const { client_id, source_type, source_ref, title, content, metadata } = doc;
  if (!client_id || !content) return { ok: false, error: "missing_fields" };

  const { data: docRow, error: dErr } = await sb
    .from("client_documents")
    .insert({
      client_id,
      source_type,
      source_ref: source_ref || null,
      title: title || null,
      content,
      metadata: metadata || {},
    })
    .select()
    .single();
  if (dErr) return { ok: false, error: dErr.message };
  return embedDocument(sb, { id: docRow.id, client_id, content });
}

// Chunk, embed and store one saved client_documents row.
async function embedDocument(sb, { id, client_id, content }) {
  const chunks = chunkText(content);
  if (chunks.length === 0) {
    return { ok: true, document_id: id, chunks: 0 };
  }

  let vectors;
  try {
    vectors = await embed(chunks);
  } catch (e) {
    console.error("[embed] Voyage call failed:", e.message);
    return { ok: false, error: "embed_failed", document_id: id };
  }

  const rows = chunks.map((chunk_text, i) => ({
    client_id,
    document_id: id,
    chunk_index: i,
    chunk_text,
    embedding: vectors[i],
  }));
  const { error: eErr } = await sb.from("client_embeddings").insert(rows);
  if (eErr) {
    console.error("[embed] chunk insert failed:", eErr.message);
    return { ok: false, error: eErr.message, document_id: id };
  }
  return { ok: true, document_id: id, chunks: chunks.length };
}

// Add a document to memory once per source_type + source_ref. If an earlier try
// saved it but couldn't embed it, this finishes that one instead.
async function ingestOnce(sb, doc) {
  const { data: docs, error } = await sb
    .from("client_documents")
    .select("id,client_id")
    .eq("source_type", doc.source_type)
    .eq("source_ref", doc.source_ref)
    .limit(1);
  if (error) return { ok: false, error: error.message };
  if (!docs.length) return ingestClientDocument(sb, doc);
  const { data: chunks, error: cErr } = await sb.from("client_embeddings").select("id").eq("document_id", docs[0].id).limit(1);
  if (cErr) return { ok: false, error: cErr.message };
  if (chunks.length) return { ok: false, error: "already_added", document_id: docs[0].id };
  // Finish with today's text, not the first try's: consent may have changed.
  const { error: uErr } = await sb.from("client_documents").update({ content: doc.content, metadata: doc.metadata || {} }).eq("id", docs[0].id);
  if (uErr) return { ok: false, error: uErr.message };
  return embedDocument(sb, { id: docs[0].id, client_id: docs[0].client_id, content: doc.content });
}

module.exports = {
  embed,
  chunkText,
  payloadToProse,
  ingestClientDocument,
  ingestOnce,
  EMBED_DIM,
  MODEL,
};
