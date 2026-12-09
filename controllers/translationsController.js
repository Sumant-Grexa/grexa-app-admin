import { isValidLang, loadAll, removeLanguage, saveChanges } from "../services/translations/storage.js";
import { providerName, translate } from "../services/translations/translator.js";

const MAX_TRANSLATE_ITEMS = 400; // texts × targets per request
const MAX_TEXT_LENGTH = 5000;

/** GET /api/translations — every <lang>.json in the bucket as flat string maps. */
export async function getTranslations(_req, res) {
  try {
    const data = await loadAll();
    res.json({ ...data, translator: providerName });
  } catch (err) {
    console.error("[translations] load failed:", err);
    res.status(500).json({ error: err.message || "Failed to load translation files" });
  }
}

/** POST /api/translations/save — body: { changes: { [lang]: { [key]: value } }, createLangs?: [lang] } */
export async function saveTranslations(req, res) {
  const changes = req.body?.changes ?? {};
  const createLangs = req.body?.createLangs ?? [];
  if (typeof changes !== "object" || Array.isArray(changes) || !Array.isArray(createLangs)) {
    return res.status(400).json({ error: "Invalid save request" });
  }
  if (!Object.keys(changes).length && !createLangs.length) {
    return res.status(400).json({ error: "Nothing to save" });
  }
  try {
    const files = await saveChanges(changes, createLangs);
    res.json({ ok: true, files });
  } catch (err) {
    console.error("[translations] save failed:", err);
    res.status(500).json({ error: err.message || "Failed to save translation files" });
  }
}

/** POST /api/translations/translate — body: { source, targets: [lang], texts: [string] } */
export async function translateTexts(req, res) {
  const { source = "en", targets, texts } = req.body || {};
  if (!isValidLang(source)) return res.status(400).json({ error: "Invalid source language" });
  if (!Array.isArray(targets) || !targets.length || !targets.every(isValidLang)) {
    return res.status(400).json({ error: "targets must be a non-empty list of language codes" });
  }
  if (!Array.isArray(texts) || !texts.length || !texts.every((t) => typeof t === "string")) {
    return res.status(400).json({ error: "texts must be a non-empty list of strings" });
  }
  if (texts.some((t) => t.length > MAX_TEXT_LENGTH)) {
    return res.status(400).json({ error: `Each text must be at most ${MAX_TEXT_LENGTH} characters` });
  }
  if (texts.length * targets.length > MAX_TRANSLATE_ITEMS) {
    return res.status(400).json({ error: `Too many items in one request (max ${MAX_TRANSLATE_ITEMS})` });
  }
  try {
    const result = await translate({ texts, source, targets: targets.filter((t) => t !== source) });
    res.json(result);
  } catch (err) {
    console.error("[translations] translate failed:", err);
    res.status(502).json({ error: err.message || "Translation failed" });
  }
}

/** DELETE /api/translations/languages/:lang — removes <lang>.json (a backup copy is kept). */
export async function deleteLanguage(req, res) {
  try {
    const result = await removeLanguage(req.params.lang);
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error("[translations] remove language failed:", err);
    res.status(err.status || 500).json({ error: err.message || "Failed to remove language" });
  }
}
