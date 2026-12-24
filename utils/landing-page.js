"use strict";
// Renders a page made in the page builder (server.js, GET /pages/:slug).
//
// The template (its HTML and CSS) is ours. Everything else, the title and each
// value put into it, was typed by whoever made the page, and anyone can make an
// account. So every value is escaped as text, and one that lands in a link, an
// image or a CSS url() must also be a web address.

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// http(s), mailto, tel, a path on this site, or #part. Anything else
// (javascript:, data:, a typo) becomes "#". Quotes, brackets and spaces are
// percent-encoded, so the value can't end the CSS url() it sits in.
const LINK_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
function safeUrl(v) {
  const s = String(v ?? "").trim();
  let out;
  if (/^(#|\/(?![/\\]))/.test(s)) out = s;
  else {
    try {
      const u = new URL(s);
      if (!LINK_SCHEMES.has(u.protocol)) return "#";
      out = u.href;
    } catch {
      return "#";
    }
  }
  return out.replace(/["'()\\<>\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

// A comma-separated list, as <li>s.
const features = (v) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => `<li>${esc(item)}</li>`)
    .join("");

// A JSON list of { url, title, description }, as cards.
function links(v) {
  let list;
  try {
    list = JSON.parse(v);
  } catch {
    return "";
  }
  if (!Array.isArray(list)) return "";
  return list
    .filter((l) => l && typeof l === "object")
    .map((l) => `<a class='link-card' href='${esc(safeUrl(l.url))}' target='_blank' rel='noopener'><h3>${esc(l.title)}</h3><p>${esc(l.description)}</p></a>`)
    .join("");
}

// One pass over the template, so a value holding {{another}} stays text. A
// placeholder nobody filled in stays as it is, as before.
const URL_SPOT = /(?:\b(?:href|src|action)\s*=\s*["']?|url\(\s*["']?)$/i;
function fill(html, values) {
  const own = (k) => Object.prototype.hasOwnProperty.call(values, k);
  return String(html).replace(/{{(\w+)}}/g, (whole, key, at, all) => {
    if (!own(key)) return whole;
    if (key === "featuresList") return features(values[key]);
    if (key === "linksGrid") return links(values[key]);
    return esc(URL_SPOT.test(all.slice(Math.max(0, at - 40), at)) ? safeUrl(values[key]) : values[key]);
  });
}

// For a value inside <script>: a JSON string that can't close the tag.
const inScript = (v) => JSON.stringify(String(v ?? "")).replace(/[<>&\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

function renderLandingPage(page, template) {
  const values = page.customizations && typeof page.customizations === "object" ? page.customizations : {};
  const id = inScript(page.id);
  return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${esc(page.pageTitle)}</title>
        <style>${template.css}</style>
      </head>
      <body>
        ${fill(template.html, values)}
        <section style="max-width:760px;margin:24px auto;padding:20px;background:#fff;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.08);font-family:system-ui,sans-serif;">
          <h3 style="margin:0 0 8px 0;">Join updates</h3>
          <p style="margin:0 0 12px 0;color:#6b7280;">Get creator updates and offers by email.</p>
          <form id="emailCaptureForm" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="captureName" type="text" placeholder="Your name" style="flex:1;min-width:140px;padding:10px;border:1px solid #d1d5db;border-radius:8px;">
            <input id="captureEmail" type="email" required placeholder="you@example.com" style="flex:2;min-width:180px;padding:10px;border:1px solid #d1d5db;border-radius:8px;">
            <button type="submit" style="padding:10px 16px;border:0;border-radius:8px;background:#111827;color:#fff;font-weight:600;">Subscribe</button>
          </form>
          <p id="emailCaptureMsg" style="margin-top:10px;font-size:13px;color:#2563eb;"></p>
        </section>
        <script>
          // Track page view
          fetch("/api/analytics/track", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              pageId: ${id},
              utm_source: new URLSearchParams(window.location.search).get("utm_source"),
              utm_medium: new URLSearchParams(window.location.search).get("utm_medium"),
              utm_content: new URLSearchParams(window.location.search).get("utm_content"),
              utm_campaign: new URLSearchParams(window.location.search).get("utm_campaign")
            })
          }).catch(e => console.log("Analytics:", e));

          const emailForm = document.getElementById("emailCaptureForm");
          emailForm?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const msg = document.getElementById("emailCaptureMsg");
            const email = document.getElementById("captureEmail").value;
            const name = document.getElementById("captureName").value;
            try {
              const res = await fetch("/api/email/capture", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ pageId: ${id}, email, name }),
              });
              const data = await res.json();
              if (!res.ok) {
                msg.textContent = data.message || data.error || "Subscription failed";
                msg.style.color = "#dc2626";
                return;
              }
              msg.textContent = data.duplicate
                ? "You're already subscribed."
                : "Thanks for subscribing.";
              msg.style.color = "#2563eb";
              emailForm.reset();
            } catch {
              msg.textContent = "Could not subscribe right now.";
              msg.style.color = "#dc2626";
            }
          });
        </script>
      </body>
      </html>
    `;
}

module.exports = { renderLandingPage, esc, safeUrl };
