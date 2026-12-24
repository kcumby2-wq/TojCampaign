const express = require("express");
const fs = require("fs");
const path = require("path");

const router = express.Router();
const MARKETPLACE_FILE = path.join(__dirname, "..", "db", "marketplace_templates.json");
const PURCHASES_FILE = path.join(__dirname, "..", "db", "marketplace_purchases.json");

function loadJson(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
}

router.get("/templates", (req, res) => {
  const userEmail = req.session?.userEmail;
  if (!userEmail) return res.status(401).json({ error: "Not authenticated" });

  const templates = loadJson(MARKETPLACE_FILE);
  const purchases = loadJson(PURCHASES_FILE).filter((p) => p.userEmail === userEmail);

  const unlockedTemplateIds = new Set(purchases.map((p) => p.templateId));
  const payload = templates.map((t) => ({
    ...t,
    unlocked: unlockedTemplateIds.has(t.id),
  }));

  res.json(payload);
});

router.post("/purchase", (req, res) => {
  const userEmail = req.session?.userEmail;
  if (!userEmail) return res.status(401).json({ error: "Not authenticated" });

  const { templateId } = req.body;
  if (!templateId) return res.status(400).json({ error: "templateId required" });

  const templates = loadJson(MARKETPLACE_FILE);
  const template = templates.find((t) => t.id === templateId);
  if (!template) return res.status(404).json({ error: "Template not found" });

  const purchases = loadJson(PURCHASES_FILE);
  const alreadyOwned = purchases.find(
    (p) => p.userEmail === userEmail && p.templateId === templateId
  );
  if (alreadyOwned) {
    return res.json({ success: true, purchase: alreadyOwned, duplicate: true });
  }

  // There's no Stripe checkout for templates yet, so none can be bought. When
  // there is, the purchase is recorded in Stripe's verified webhook, never here.
  res.status(503).json({
    error: "checkout_not_available",
    message: "Templates aren't on sale yet. Nothing was charged.",
  });
});

module.exports = router;
