/*
 * In-memory model of every <lang>.json plus unsaved edits.
 * Pure data: no DOM here.
 */

export const PLACEHOLDER_RE = /\{[^{}\s]+\}|%(?:\d+\$)?[sdif@]/g;
export const tokensOf = (s) => (s || "").match(PLACEHOLDER_RE) || [];

const RTL = new Set(["ar", "fa", "he", "iw", "ps", "sd", "ur", "yi", "ug", "ckb", "dv"]);
export const isRtl = (lang) => RTL.has(String(lang).split(/[-_]/)[0].toLowerCase());

let displayNames = null;
try {
  displayNames = new Intl.DisplayNames(["en"], { type: "language" });
} catch {
  /* very old browser: fall back to codes */
}
export function langName(code) {
  try {
    const name = displayNames?.of(code.replace(/_/g, "-"));
    if (name && name.toLowerCase() !== code.toLowerCase()) return name;
  } catch {
    /* invalid tag */
  }
  return code;
}

const pairId = (lang, key) => `${lang}\u0001${key}`;

export class TranslationStore {
  constructor() {
    this.sourceLang = "en";
    this.langs = [];
    this.keys = [];
    this.original = {};
    this.edits = {};
    this.auto = new Set();
    this.newLangs = new Set(); // added in the editor, file created on save
    this.deletedKeys = new Set(); // removed from every file on save
    this.translator = "";
  }

  load(data) {
    this.sourceLang = data.sourceLang || "en";
    this.prefix = data.prefix || "";
    this.translator = data.translator || "";
    const langs = data.files.map((f) => f.lang);
    this.langs = [
      ...(langs.includes(this.sourceLang) ? [this.sourceLang] : []),
      ...langs.filter((l) => l !== this.sourceLang).sort(),
    ];
    this.original = Object.fromEntries(data.files.map((f) => [f.lang, f.strings || {}]));
    this.edits = Object.fromEntries(this.langs.map((l) => [l, {}]));
    this.auto = new Set();
    this.newLangs = new Set();
    this.deletedKeys = new Set();
    this.keys = this.savedKeys();
  }

  /** Keys present in the files, source-language order first. */
  savedKeys() {
    const seen = new Set();
    const keys = [];
    for (const lang of this.langs) {
      for (const k of Object.keys(this.original[lang] || {})) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    return keys;
  }

  /** Langs whose file currently has this key. */
  langsWithKey(key) {
    return this.langs.filter((l) => Object.prototype.hasOwnProperty.call(this.original[l] || {}, key));
  }

  isDeleted(key) {
    return this.deletedKeys.has(key);
  }

  /**
   * Stages removal of a key from every file. A key that was never saved
   * (added in this session) is simply dropped.
   */
  deleteKey(key) {
    for (const lang of this.langs) {
      delete this.edits[lang][key];
      this.auto.delete(pairId(lang, key));
    }
    this.keys = this.keys.filter((k) => k !== key);
    if (this.langsWithKey(key).length) this.deletedKeys.add(key);
  }

  sortLangs() {
    this.langs = [
      ...(this.langs.includes(this.sourceLang) ? [this.sourceLang] : []),
      ...this.langs.filter((l) => l !== this.sourceLang).sort(),
    ];
  }

  /** Stages a new language; its file is created on save. */
  addLang(lang) {
    if (this.langs.includes(lang)) return false;
    this.langs.push(lang);
    this.sortLangs();
    this.original[lang] = {};
    this.edits[lang] = {};
    this.newLangs.add(lang);
    return true;
  }

  /** Drops a staged (not yet saved) language and its edits. */
  dropNewLang(lang) {
    if (!this.newLangs.has(lang)) return;
    this.newLangs.delete(lang);
    this.langs = this.langs.filter((l) => l !== lang);
    delete this.original[lang];
    delete this.edits[lang];
    for (const id of [...this.auto]) if (id.startsWith(`${lang}\u0001`)) this.auto.delete(id);
  }

  isNewLang(lang) {
    return this.newLangs.has(lang);
  }

  get targetLangs() {
    return this.langs.filter((l) => l !== this.sourceLang);
  }

  hasKey(key) {
    return this.keys.includes(key);
  }

  orig(lang, key) {
    return this.original[lang]?.[key] ?? "";
  }

  val(lang, key) {
    const e = this.edits[lang];
    return e && Object.prototype.hasOwnProperty.call(e, key) ? e[key] : this.orig(lang, key);
  }

  isDirty(lang, key) {
    const e = this.edits[lang];
    return !!e && Object.prototype.hasOwnProperty.call(e, key) && e[key] !== this.orig(lang, key);
  }

  isAuto(lang, key) {
    return this.auto.has(pairId(lang, key));
  }

  set(lang, key, value, { auto = false } = {}) {
    if (!this.edits[lang]) return;
    if (this.deletedKeys.has(key)) {
      // Re-adding a key that is pending deletion: start fresh, old values stay removed.
      this.deletedKeys.delete(key);
      for (const l of this.langsWithKey(key)) this.edits[l][key] = "";
    }
    if (value === this.orig(lang, key)) delete this.edits[lang][key];
    else this.edits[lang][key] = value;
    if (auto) this.auto.add(pairId(lang, key));
    else this.auto.delete(pairId(lang, key));
    if (!this.keys.includes(key)) this.keys.push(key);
  }

  accept(lang, key) {
    this.auto.delete(pairId(lang, key));
  }

  status(lang, key) {
    const v = this.val(lang, key);
    if (!v.trim()) return "missing";
    if (lang !== this.sourceLang) {
      const need = tokensOf(this.val(this.sourceLang, key));
      if (need.some((t) => !v.includes(t))) return "warn";
    }
    if (this.isAuto(lang, key)) return "auto";
    return this.isDirty(lang, key) ? "edited" : "ok";
  }

  info(key) {
    let missing = 0;
    let auto = 0;
    let warn = false;
    let dirty = false;
    for (const lang of this.langs) {
      const st = this.status(lang, key);
      if (st === "missing") missing++;
      else if (st === "auto") auto++;
      else if (st === "warn") warn = true;
      if (!dirty && this.isDirty(lang, key)) dirty = true;
    }
    return { missing, auto, warn, dirty };
  }

  missingPairs(keys) {
    const out = [];
    for (const key of keys) {
      if (!this.val(this.sourceLang, key).trim()) continue;
      for (const lang of this.targetLangs) if (!this.val(lang, key).trim()) out.push([key, lang]);
    }
    return out;
  }

  /** Unsaved value edits plus languages waiting to be created. */
  dirtyCount() {
    return (
      this.newLangs.size +
      this.deletedKeys.size +
      this.langs.reduce((n, l) => n + Object.keys(this.edits[l]).filter((k) => this.isDirty(l, k)).length, 0)
    );
  }

  unreviewedCount() {
    let n = 0;
    for (const id of this.auto) {
      const [lang, key] = id.split("\u0001");
      if (this.isDirty(lang, key)) n++;
    }
    return n;
  }

  /** { [lang]: { [key]: value } } of everything that differs from the files. */
  changes() {
    const out = {};
    for (const lang of this.langs) {
      for (const key of Object.keys(this.edits[lang])) {
        if (!this.isDirty(lang, key)) continue;
        (out[lang] ||= {})[key] = this.edits[lang][key];
      }
    }
    // An empty value removes the key from that file.
    for (const key of this.deletedKeys) {
      for (const lang of this.langsWithKey(key)) (out[lang] ||= {})[key] = "";
    }
    return out;
  }

  discard() {
    for (const lang of [...this.newLangs]) this.dropNewLang(lang);
    this.edits = Object.fromEntries(this.langs.map((l) => [l, {}]));
    this.auto = new Set();
    this.deletedKeys = new Set();
    this.keys = this.savedKeys();
  }
}

/** Flattens nested objects to dot-joined keys; keeps string leaves only. */
export function flattenStrings(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else if (v && typeof v === "object" && !Array.isArray(v)) flattenStrings(v, key, out);
  }
  return out;
}
