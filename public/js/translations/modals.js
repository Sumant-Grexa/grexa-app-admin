import { flattenStrings, langName } from "./store.js";

const $ = (id) => document.getElementById(id);
const KEY_RE = /^[A-Za-z0-9_.\-]+$/;
const NEW_LANG_RE = /^[a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})?$/;
const escHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function modal(overlayId, closeIds, onOpen) {
  const overlay = $(overlayId);
  const close = () => overlay.classList.add("hidden");
  const open = () => {
    onOpen?.();
    overlay.classList.remove("hidden");
  };
  closeIds.forEach((id) => $(id).addEventListener("click", close));
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  return { open, close };
}

function showError(el, msg) {
  el.textContent = msg;
  el.classList.toggle("hidden", !msg);
}

/* ── Add new entries ───────────────────────────────────────────────────────── */
export function initAddEntriesModal({ store, openBtn, onAdded }) {
  const rowsEl = $("tr-add-rows");
  const errEl = $("tr-add-error");

  function addRow(focus = true) {
    const row = document.createElement("div");
    row.className = "tr-add-row";
    row.innerHTML = `
      <input class="field-input" data-f="key" placeholder="e.g. home.welcome_title" autocomplete="off" spellcheck="false" aria-label="Key" />
      <textarea class="field-input tr-add-en" data-f="en" rows="1" placeholder="English text" aria-label="English text"></textarea>
      <button type="button" class="tr-icon-btn" data-act="remove" aria-label="Remove this key">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
      </button>`;
    rowsEl.appendChild(row);
    if (focus) row.querySelector('[data-f="key"]').focus();
    return row;
  }

  const m = modal("tr-add-modal", ["tr-add-close", "tr-add-cancel"], () => {
    rowsEl.innerHTML = "";
    showError(errEl, "");
    addRow(false);
    addRow(false);
    addRow(false);
    $("tr-add-lang-count").textContent = String(store.targetLangs.length);
    setTimeout(() => rowsEl.querySelector('[data-f="key"]').focus(), 0);
  });

  openBtn.addEventListener("click", m.open);
  $("tr-add-row-btn").addEventListener("click", () => addRow());

  rowsEl.addEventListener("click", (e) => {
    const b = e.target.closest('[data-act="remove"]');
    if (!b) return;
    b.closest(".tr-add-row").remove();
    if (!rowsEl.children.length) addRow();
  });

  // Paste "key<TAB>text" or "key=text" lines into a key field to fill several rows at once.
  rowsEl.addEventListener("paste", (e) => {
    const input = e.target.closest('[data-f="key"]');
    if (!input) return;
    const text = e.clipboardData.getData("text");
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const parsed = lines.map((l) => l.match(/^\s*([^\t=]+?)\s*(?:\t|=)\s*(.*)$/));
    if (lines.length < 2 && !parsed[0]) return;
    if (!parsed.every(Boolean)) return;
    e.preventDefault();
    let row = input.closest(".tr-add-row");
    parsed.forEach((p, i) => {
      if (i > 0) {
        row = row.nextElementSibling || addRow(false);
      }
      row.querySelector('[data-f="key"]').value = p[1];
      row.querySelector('[data-f="en"]').value = p[2];
    });
  });

  // Enter in the last English field adds a row (Shift+Enter for a newline).
  rowsEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || !e.target.matches('[data-f="en"]')) return;
    e.preventDefault();
    const row = e.target.closest(".tr-add-row");
    (row.nextElementSibling?.querySelector('[data-f="key"]') || addRow().querySelector('[data-f="key"]')).focus();
  });

  $("tr-add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const entries = [];
    const seen = new Set();
    for (const row of rowsEl.querySelectorAll(".tr-add-row")) {
      const key = row.querySelector('[data-f="key"]').value.trim();
      const en = row.querySelector('[data-f="en"]').value.trim();
      if (!key && !en) continue;
      const fail = (msg) => {
        showError(errEl, msg);
        row.querySelector(key ? '[data-f="en"]' : '[data-f="key"]').focus();
      };
      if (!key) return fail("Every row with English text needs a key.");
      if (!KEY_RE.test(key)) return fail(`"${key}": keys may only use letters, numbers, "_", "-" and ".".`);
      if (!en) return fail(`"${key}" needs its English text.`);
      if (seen.has(key)) return fail(`"${key}" is listed twice.`);
      if (store.hasKey(key)) return fail(`"${key}" already exists — edit it in the table instead.`);
      // A key pending deletion may be re-added: it starts fresh with only the new English text.
      seen.add(key);
      entries.push({ key, en });
    }
    if (!entries.length) return showError(errEl, "Add at least one key with its English text.");

    for (const { key, en } of entries) store.set(store.sourceLang, key, en);
    m.close();
    onAdded(
      entries.map((x) => x.key),
      { translate: $("tr-add-translate").checked }
    );
  });
}

/* ── Append JSON files ─────────────────────────────────────────────────────── */
/**
 * Takes several <lang>.json files at once. A file for an existing language is
 * merged into it; a file for an unknown language stages that language first.
 * onAppended({ results: [{ lang, isNew, applied, skipped, newKeys }], newLangs })
 */
export function initAppendJsonModal({ store, openBtn, onAppended }) {
  const errEl = $("tr-append-error");
  const listEl = $("tr-append-list");
  const input = $("tr-append-files");
  const drop = $("tr-append-drop");
  const submit = $("tr-append-submit");
  let picked = []; // { name, lang, entries, error }

  // Match an existing language case-insensitively (EN.json → en).
  const resolveLang = (code) => store.langs.find((l) => l.toLowerCase() === code.toLowerCase()) || code;

  async function readFile(file) {
    const name = file.name;
    const code = name.replace(/\.json$/i, "").trim();
    const item = { name, lang: resolveLang(code), entries: [], error: "" };
    if (!/\.json$/i.test(name)) return { ...item, error: "Not a .json file." };
    if (!store.langs.includes(item.lang) && !NEW_LANG_RE.test(code)) {
      return { ...item, error: "File name must be a language code, e.g. en.json or pt_BR.json." };
    }
    let obj;
    try {
      obj = JSON.parse(await file.text());
    } catch (err) {
      return { ...item, error: `Invalid JSON: ${err.message}` };
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ...item, error: "The JSON must be an object." };
    item.entries = Object.entries(flattenStrings(obj)).filter(([k]) => k.trim());
    if (!item.entries.length) item.error = "No string values found.";
    return item;
  }

  function render() {
    listEl.classList.toggle("hidden", !picked.length);
    listEl.innerHTML = picked
      .map((p, i) => {
        const isNew = !store.langs.includes(p.lang);
        const tag = p.error
          ? ""
          : isNew
            ? `<span class="tr-badge st-new">new language</span>`
            : `<span class="tr-badge st-edited">append</span>`;
        return `
          <div class="tr-lang-row">
            <span class="tr-lang-name">${p.error ? escHtml(p.name) : escHtml(langName(p.lang))}</span>
            ${p.error ? "" : `<span class="tr-code">${escHtml(p.lang)}.json</span>`}
            ${tag}
            <span class="tr-spacer"></span>
            ${p.error ? "" : `<span class="tr-lang-stat">${p.entries.length} key${p.entries.length === 1 ? "" : "s"}</span>`}
            <button type="button" class="tr-icon-btn" data-i="${i}" aria-label="Remove ${escHtml(p.name)}">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
            ${p.error ? `<span class="tr-append-err">${escHtml(p.error)}</span>` : ""}
          </div>`;
      })
      .join("");
    const valid = picked.filter((p) => !p.error).length;
    submit.disabled = !valid;
    submit.textContent = valid > 1 ? `Append ${valid} files` : "Append";
  }

  async function addFiles(files) {
    showError(errEl, "");
    const items = await Promise.all([...files].map(readFile));
    for (const item of items) {
      // A later file for the same language replaces the earlier one.
      const at = picked.findIndex((p) => !item.error && !p.error && p.lang === item.lang);
      if (at >= 0) picked[at] = item;
      else picked.push(item);
    }
    render();
  }

  const m = modal("tr-append-modal", ["tr-append-close", "tr-append-cancel"], () => {
    showError(errEl, "");
    picked = [];
    input.value = "";
    render();
    setTimeout(() => input.focus(), 0);
  });

  openBtn.addEventListener("click", m.open);

  input.addEventListener("change", () => {
    if (input.files.length) addFiles(input.files);
    input.value = "";
  });
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  listEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    picked.splice(Number(b.dataset.i), 1);
    render();
  });

  $("tr-append-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const files = picked.filter((p) => !p.error);
    if (!files.length) return showError(errEl, "Pick at least one valid <lang>.json file.");

    const overwrite = $("tr-append-overwrite").checked;
    const newLangs = [];
    const results = [];
    for (const { lang, entries } of files) {
      const isNew = !store.langs.includes(lang);
      if (isNew) {
        store.addLang(lang);
        newLangs.push(lang);
      }
      let applied = 0;
      let skipped = 0;
      let newKeys = 0;
      for (const [key, value] of entries) {
        const exists = store.hasKey(key);
        if (!overwrite && store.val(lang, key).trim()) {
          skipped++;
          continue;
        }
        if (store.val(lang, key) === value) continue;
        store.set(lang, key, value);
        applied++;
        if (!exists) newKeys++;
      }
      results.push({ lang, isNew, applied, skipped, newKeys });
    }
    m.close();
    picked = [];
    onAppended({ results, newLangs });
  });
}

/* ── Languages (add / remove) ──────────────────────────────────────────────── */
const SUGGESTED = [
  "hi", "bn", "mr", "ta", "te", "kn", "ml", "gu", "pa", "or", "ur", "as", "ne", "si",
  "ar", "fr", "es", "de", "pt", "pt_BR", "it", "ru", "tr", "id", "th", "vi", "ja", "ko", "zh_CN", "zh_TW",
];

/**
 * onAdd(lang, { prefill }) — stage a new language.
 * onRemove(lang) → Promise — delete a saved language file (or drop a staged one).
 */
export function initLanguagesModal({ store, openBtn, onAdd, onRemove }) {
  const errEl = $("tr-langs-error");
  const listEl = $("tr-lang-list");
  const codeEl = $("tr-lang-code");
  let confirming = null;
  let removing = false;

  function renderList() {
    const total = store.keys.length || 1;
    listEl.innerHTML = store.langs
      .map((l) => {
        const done = store.keys.filter((k) => store.val(l, k).trim()).length;
        const isSource = l === store.sourceLang;
        const isNew = store.isNewLang(l);
        const tag = isSource
          ? `<span class="tr-badge st-source">source</span>`
          : isNew
            ? `<span class="tr-badge st-new">new · created on save</span>`
            : "";
        const confirmBox =
          confirming === l
            ? `<div class="tr-lang-confirm">
                <p>This deletes <strong>${escHtml(l)}.json</strong> from the bucket now, and the app stops
                  getting ${escHtml(langName(l))}. A backup copy is kept in
                  <code>${escHtml(store.prefix)}/_removed/</code>. Type <strong>${escHtml(l)}</strong> to confirm.</p>
                <input class="field-input" data-role="confirm-input" autocomplete="off" spellcheck="false" aria-label="Type ${escHtml(l)} to confirm" />
                <button type="button" class="btn-danger" data-act="confirm-remove" disabled>${removing ? "Removing…" : "Delete file"}</button>
                <button type="button" class="btn-ghost" data-act="cancel-remove">Cancel</button>
              </div>`
            : "";
        return `
          <div class="tr-lang-row" data-lang="${escHtml(l)}">
            <span class="tr-lang-name">${escHtml(langName(l))}</span>
            <span class="tr-code">${escHtml(l)}.json</span>
            ${tag}
            <span class="tr-spacer"></span>
            <span class="tr-lang-stat">${done} / ${store.keys.length} · ${Math.round((done / total) * 100)}%</span>
            ${isSource ? "" : `<button type="button" class="btn-ghost tr-btn-remove" data-act="remove" ${confirming === l ? "disabled" : ""}>${isNew ? "Discard" : "Remove"}</button>`}
            ${confirmBox}
          </div>`;
      })
      .join("");
    listEl.querySelector('[data-role="confirm-input"]')?.focus();
  }

  function updatePreview() {
    const code = codeEl.value.trim();
    const preview = $("tr-lang-preview");
    if (!code) preview.textContent = "The file is named <code>.json and created when you save.";
    else if (!NEW_LANG_RE.test(code)) preview.textContent = "Use a language code like fr, pt_BR or zh-TW.";
    else if (store.langs.includes(code)) preview.textContent = `${code}.json already exists.`;
    else preview.textContent = `${langName(code)} → ${code}.json, created when you save.`;
  }

  const m = modal("tr-langs-modal", ["tr-langs-close", "tr-langs-done"], () => {
    confirming = null;
    showError(errEl, "");
    codeEl.value = "";
    $("tr-lang-key-count").textContent = String(store.keys.filter((k) => store.val(store.sourceLang, k).trim()).length);
    $("tr-lang-suggestions").innerHTML = SUGGESTED.filter((c) => !store.langs.includes(c))
      .map((c) => `<option value="${c}">${escHtml(langName(c))}</option>`)
      .join("");
    updatePreview();
    renderList();
    setTimeout(() => codeEl.focus(), 0);
  });

  openBtn.addEventListener("click", m.open);
  codeEl.addEventListener("input", updatePreview);

  $("tr-lang-add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const code = codeEl.value.trim();
    if (!NEW_LANG_RE.test(code)) return showError(errEl, "Use a language code like fr, pt_BR or zh-TW.");
    if (store.langs.includes(code)) return showError(errEl, `${code}.json already exists.`);
    showError(errEl, "");
    m.close();
    onAdd(code, { prefill: $("tr-lang-prefill").checked });
  });

  listEl.addEventListener("input", (e) => {
    if (!e.target.matches('[data-role="confirm-input"]')) return;
    listEl.querySelector('[data-act="confirm-remove"]').disabled = removing || e.target.value.trim() !== confirming;
  });

  listEl.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || removing) return;
    const lang = b.closest(".tr-lang-row")?.dataset.lang;
    showError(errEl, "");
    if (b.dataset.act === "cancel-remove") {
      confirming = null;
      return renderList();
    }
    if (b.dataset.act === "remove") {
      if (store.isNewLang(lang)) {
        await onRemove(lang);
        return renderList();
      }
      const pending = store.dirtyCount();
      if (pending > 0) {
        return showError(errEl, `Save or discard your ${pending} unsaved change${pending === 1 ? "" : "s"} before removing a language.`);
      }
      confirming = lang;
      return renderList();
    }
    if (b.dataset.act === "confirm-remove") {
      removing = true;
      renderList();
      try {
        await onRemove(lang);
        confirming = null;
      } catch (err) {
        showError(errEl, `Couldn't remove ${lang}.json: ${err.message}`);
      } finally {
        removing = false;
        renderList();
      }
    }
  });
}
