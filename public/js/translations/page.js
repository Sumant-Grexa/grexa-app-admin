import { api } from "../api.js";
import { TranslationStore, isRtl, langName, tokensOf } from "./store.js";
import { initAddEntriesModal, initAppendJsonModal, initLanguagesModal } from "./modals.js";

/* ── State ─────────────────────────────────────────────────────────────────── */
const store = new TranslationStore();
const PAGE_SIZE = 200;
const COLS_STORAGE_KEY = "translations.columns";

const ui = {
  filter: "all",
  search: "",
  sel: null,
  cols: [],
  limit: PAGE_SIZE,
  list: [], // keys currently matching filter + search
  busy: false,
};

const FILTERS = [
  ["all", "Everything"],
  ["missing", "Has missing"],
  ["warn", "Placeholder issues"],
  ["auto", "Auto-filled · review"],
  ["edited", "Unsaved edits"],
];

const BADGES = {
  missing: "Missing",
  warn: "Placeholder missing",
  edited: "Edited",
  auto: "Auto · review",
  ok: "Done",
};

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ── Toast ─────────────────────────────────────────────────────────────────── */
let toastTimer = null;
function toast(msg, kind = "info", sticky = false) {
  const el = $("tr-toast");
  el.textContent = msg;
  el.className = `tr-toast tr-toast-${kind}`;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => el.classList.add("hidden"), kind === "error" ? 7000 : 3500);
}

/* ── Filtering ─────────────────────────────────────────────────────────────── */
function passesFilter(key, filter = ui.filter) {
  if (filter === "all") return true;
  const i = store.info(key);
  return (
    (filter === "missing" && i.missing > 0) ||
    (filter === "warn" && i.warn) ||
    (filter === "auto" && i.auto > 0) ||
    (filter === "edited" && i.dirty)
  );
}

function computeList() {
  const q = ui.search.trim().toLowerCase();
  ui.list = store.keys.filter(
    (k) =>
      passesFilter(k) &&
      (!q || k.toLowerCase().includes(q) || store.langs.some((l) => store.val(l, k).toLowerCase().includes(q)))
  );
  if (ui.list.length && !ui.list.includes(ui.sel)) ui.sel = ui.list[0];
}

/* ── Header + sidebar ──────────────────────────────────────────────────────── */
function renderMeta() {
  let missing = 0;
  const counts = Object.fromEntries(FILTERS.map(([id]) => [id, 0]));
  for (const k of store.keys) {
    const i = store.info(k);
    missing += i.missing;
    counts.all++;
    if (i.missing) counts.missing++;
    if (i.warn) counts.warn++;
    if (i.auto) counts.auto++;
    if (i.dirty) counts.edited++;
  }

  const summary = $("tr-summary");
  summary.textContent = `${store.langs.length} files · ${store.keys.length} keys · ${missing} missing`;
  summary.classList.remove("hidden");

  const dirty = store.dirtyCount();
  const save = $("tr-save-btn");
  save.textContent = `Save changes · ${dirty}`;
  save.disabled = !dirty || ui.busy;
  $("tr-discard-btn").disabled = !dirty || ui.busy;

  $("tr-filters").innerHTML = FILTERS.map(
    ([id, label]) => `
      <button class="tr-filter${ui.filter === id ? " active" : ""}" data-filter="${id}">
        <span>${label}</span><span class="tr-count">${counts[id]}</span>
      </button>`
  ).join("");

  const total = store.keys.length || 1;
  $("tr-completion").innerHTML = store.langs
    .map((l) => {
      const done = store.keys.filter((k) => store.val(l, k).trim()).length;
      const pct = Math.round((done / total) * 100);
      const color = pct === 100 ? "var(--tr-green)" : pct >= 60 ? "var(--tr-indigo)" : "var(--tr-orange)";
      return `
        <div class="tr-comp-row">
          <div class="tr-comp-head"><span>${esc(langName(l))} <span class="tr-code">${esc(l)}</span></span><span class="tr-code">${pct}%</span></div>
          <div class="tr-bar"><div style="width:${pct}%;background:${color}"></div></div>
        </div>`;
    })
    .join("");

  const fillable = store.missingPairs(store.keys).length;
  const fillAll = $("tr-fill-all-btn");
  fillAll.textContent = fillable ? `Auto-fill all missing (${fillable})` : "Nothing missing to auto-fill";
  fillAll.disabled = !fillable || ui.busy;
}

let metaQueued = false;
function queueMeta() {
  if (metaQueued) return;
  metaQueued = true;
  requestAnimationFrame(() => {
    metaQueued = false;
    renderMeta();
  });
}

/* ── Column chips ──────────────────────────────────────────────────────────── */
function renderChips() {
  $("tr-chips").innerHTML = store.langs
    .map(
      (l) =>
        `<button class="tr-chip${ui.cols.includes(l) ? " on" : ""}" data-lang="${esc(l)}" title="${esc(langName(l))}"
          aria-pressed="${ui.cols.includes(l)}">${esc(l.toUpperCase())}</button>`
    )
    .join("");
}

/* ── Table ─────────────────────────────────────────────────────────────────── */
function badgesHtml(key) {
  const i = store.info(key);
  return [
    i.missing ? `<span class="tr-badge st-missing">${i.missing} missing</span>` : "",
    i.warn ? `<span class="tr-badge st-warn">placeholder</span>` : "",
    i.auto ? `<span class="tr-badge st-auto">${i.auto} to review</span>` : "",
    i.dirty ? `<span class="tr-badge st-edited">edited</span>` : "",
  ].join("");
}

function renderTable() {
  computeList();
  const cols = store.langs.filter((l) => ui.cols.includes(l));

  $("tr-thead").innerHTML = `<tr>
      <th class="tr-th-key">Key</th>
      ${cols
        .map(
          (l) =>
            `<th>${esc(langName(l))} <span class="tr-code">${esc(l)}.json</span>${
              store.isNewLang(l) ? ` <span class="tr-badge st-new">new</span>` : ""
            }</th>`
        )
        .join("")}
    </tr>`;

  const rows = ui.list.slice(0, ui.limit);
  $("tr-tbody").innerHTML = rows
    .map(
      (key, i) => `
      <tr data-i="${i}" class="${key === ui.sel ? "sel" : ""}">
        <td class="tr-td-key">
          <div class="tr-key">${esc(key)}</div>
          <div class="tr-badges">${badgesHtml(key)}</div>
        </td>
        ${cols
          .map(
            (l) => `<td class="tr-td-cell"><input class="tr-cell st-${store.status(l, key)}" data-lang="${esc(l)}"
              value="${esc(store.val(l, key))}" dir="${isRtl(l) ? "rtl" : "ltr"}" placeholder="Missing — type to add"
              aria-label="${esc(key)} ${esc(langName(l))}" spellcheck="false" /></td>`
          )
          .join("")}
      </tr>`
    )
    .join("");

  $("tr-empty").classList.toggle("hidden", ui.list.length > 0);
  const more = $("tr-more-btn");
  const remaining = ui.list.length - rows.length;
  more.classList.toggle("hidden", remaining <= 0);
  more.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more · ${remaining} not shown`;
}

function rowFor(key) {
  const i = ui.list.indexOf(key);
  if (i < 0 || i >= ui.limit) return null;
  return $("tr-tbody").querySelector(`tr[data-i="${i}"]`);
}

/** Refreshes one row's badges, cell colours and (unless focused) values. */
function refreshRow(key) {
  const tr = rowFor(key);
  if (!tr) return;
  tr.querySelector(".tr-badges").innerHTML = badgesHtml(key);
  for (const input of tr.querySelectorAll("input.tr-cell")) {
    const l = input.dataset.lang;
    if (document.activeElement !== input && input.value !== store.val(l, key)) input.value = store.val(l, key);
    input.className = `tr-cell st-${store.status(l, key)}`;
  }
}

/* ── Side panel ────────────────────────────────────────────────────────────── */
function renderPanel() {
  const panel = $("tr-panel");
  const key = ui.sel;
  if (!key || !store.hasKey(key)) {
    panel.innerHTML = `<div class="tr-panel-empty">Select a key to edit it in every language.</div>`;
    return;
  }
  const idx = ui.list.indexOf(key);
  const en = store.val(store.sourceLang, key);
  const tokens = tokensOf(en);
  const missing = store.missingPairs([key]).length;
  const autoCount = store.targetLangs.filter((l) => store.isAuto(l, key)).length;

  panel.innerHTML = `
    <div class="tr-panel-head">
      <div class="tr-panel-nav">
        <span class="tr-eyebrow">Editing key · ${idx >= 0 ? idx + 1 : "–"} of ${ui.list.length}</span>
        <div class="tr-nav-btns">
          <button class="tr-icon-btn" data-act="prev" aria-label="Previous key"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
          <button class="tr-icon-btn" data-act="next" aria-label="Next key"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button>
        </div>
      </div>
      <div class="tr-panel-key-row">
        <div class="tr-panel-key">${esc(key)}</div>
        <button class="tr-link tr-link-danger" data-act="delete-key" ${ui.busy ? "disabled" : ""}>Delete key</button>
      </div>
      <div class="tr-source">
        <div class="tr-source-label">${esc(langName(store.sourceLang))} (source)</div>
        <div class="tr-source-text" id="tr-source-text">${esc(en) || "—"}</div>
        ${tokens.length ? `<div class="tr-source-tokens">Keep placeholders: <span class="tr-code tr-indigo">${esc(tokens.join("  "))}</span></div>` : ""}
      </div>
      <div class="tr-panel-actions">
        <button class="tr-btn-auto" data-act="fill" ${!missing || ui.busy ? "disabled" : ""}>Auto-fill ${missing} missing</button>
        ${autoCount ? `<button class="tr-btn-accept" data-act="accept-all">✓ Accept ${autoCount} auto</button>` : ""}
      </div>
    </div>
    <div class="tr-panel-body">
      ${store.targetLangs
        .map((l) => {
          const st = store.status(l, key);
          return `
          <div class="tr-plang" data-lang="${esc(l)}">
            <div class="tr-plang-head">
              <label for="tr-p-${esc(l)}" class="tr-plang-name">${esc(langName(l))}</label>
              <span class="tr-code">${esc(l)}</span>
              <span class="tr-badge st-${st}" data-role="badge">${BADGES[st]}</span>
              <span class="tr-spacer"></span>
              <button class="tr-link tr-link-ok${st === "auto" ? "" : " hidden"}" data-act="accept">✓ Looks good</button>
              <button class="tr-link tr-link-purple" data-act="translate" ${!en.trim() || ui.busy ? "disabled" : ""}>Translate</button>
              <button class="tr-link" data-act="copy">Copy ${esc(store.sourceLang.toUpperCase())}</button>
            </div>
            <textarea id="tr-p-${esc(l)}" rows="2" dir="${isRtl(l) ? "rtl" : "ltr"}" class="tr-ptext st-${st}"
              placeholder="Add ${esc(langName(l))} translation…">${esc(store.val(l, key))}</textarea>
          </div>`;
        })
        .join("")}
    </div>`;
}

/** Updates the panel in place (keeps focus and caret) after a value changes. */
function refreshPanel() {
  const key = ui.sel;
  const panel = $("tr-panel");
  if (!key || !panel.querySelector(".tr-panel-body")) return;
  const en = store.val(store.sourceLang, key);
  const src = $("tr-source-text");
  if (src && src.textContent !== (en || "—")) {
    renderPanel(); // source changed: placeholder hints and buttons depend on it
    return;
  }
  for (const box of panel.querySelectorAll(".tr-plang")) {
    const l = box.dataset.lang;
    const st = store.status(l, key);
    const ta = box.querySelector("textarea");
    if (document.activeElement !== ta && ta.value !== store.val(l, key)) ta.value = store.val(l, key);
    ta.className = `tr-ptext st-${st}`;
    const badge = box.querySelector('[data-role="badge"]');
    badge.className = `tr-badge st-${st}`;
    badge.textContent = BADGES[st];
    box.querySelector('[data-act="accept"]').classList.toggle("hidden", st !== "auto");
  }
  const missing = store.missingPairs([key]).length;
  const fill = panel.querySelector('[data-act="fill"]');
  fill.textContent = `Auto-fill ${missing} missing`;
  fill.disabled = !missing || ui.busy;
  const autoCount = store.targetLangs.filter((l) => store.isAuto(l, key)).length;
  const acceptAll = panel.querySelector('[data-act="accept-all"]');
  if (!!acceptAll !== !!autoCount) renderPanel();
  else if (acceptAll) acceptAll.textContent = `✓ Accept ${autoCount} auto`;
}

function select(key, { scroll = false } = {}) {
  if (!key || key === ui.sel) return;
  const prev = rowFor(ui.sel);
  if (prev) prev.classList.remove("sel");
  ui.sel = key;
  const tr = rowFor(key);
  if (tr) {
    tr.classList.add("sel");
    if (scroll) tr.scrollIntoView({ block: "nearest" });
  }
  renderPanel();
}

function step(n) {
  if (!ui.list.length) return;
  const idx = Math.max(0, ui.list.indexOf(ui.sel));
  const nextIdx = (idx + n + ui.list.length) % ui.list.length;
  if (nextIdx >= ui.limit) {
    ui.limit = nextIdx + 1;
    renderTable();
  }
  select(ui.list[nextIdx], { scroll: true });
}

/* ── Value changes ─────────────────────────────────────────────────────────── */
function changed(keys) {
  for (const k of new Set(keys)) refreshRow(k);
  if (keys.includes(ui.sel)) refreshPanel();
  queueMeta();
}

function renderAll() {
  renderMeta();
  renderChips();
  renderTable();
  renderPanel();
}

/* ── Translator ────────────────────────────────────────────────────────────── */
const MAX_ITEMS_PER_REQUEST = 300;

function setBusy(busy) {
  ui.busy = busy;
  for (const id of ["tr-add-btn", "tr-append-btn", "tr-langs-btn"]) $(id).disabled = busy;
  renderMeta();
  refreshPanel();
  for (const b of $("tr-panel").querySelectorAll('[data-act="translate"]')) {
    b.disabled = busy || !store.val(store.sourceLang, ui.sel).trim();
  }
}

/**
 * Translates [key, lang] pairs from the source language and stores results as
 * auto-filled (to review). Keys needing the same set of languages share a request.
 */
async function translatePairs(pairs) {
  if (!pairs.length) return;
  if (ui.busy) {
    toast("A translation is already running.", "info");
    return;
  }
  const byKey = new Map();
  for (const [key, lang] of pairs) {
    if (!store.val(store.sourceLang, key).trim()) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(lang);
  }
  const groups = new Map();
  for (const [key, langs] of byKey) {
    const sig = langs.sort().join(",");
    if (!groups.has(sig)) groups.set(sig, { langs, keys: [] });
    groups.get(sig).keys.push(key);
  }
  const requests = [];
  for (const { langs, keys } of groups.values()) {
    const perReq = Math.max(1, Math.floor(MAX_ITEMS_PER_REQUEST / langs.length));
    for (let i = 0; i < keys.length; i += perReq) requests.push({ langs, keys: keys.slice(i, i + perReq) });
  }

  const total = requests.reduce((n, r) => n + r.keys.length * r.langs.length, 0);
  let done = 0;
  let filled = 0;
  const failures = new Map();
  setBusy(true);
  toast(`Translating 0 / ${total}…`, "info", true);

  try {
    for (const req of requests) {
      const texts = req.keys.map((k) => store.val(store.sourceLang, k));
      try {
        const res = await api("POST", "/api/translations/translate", {
          source: store.sourceLang,
          targets: req.langs,
          texts,
        });
        for (const lang of req.langs) {
          const out = res.translations?.[lang] || [];
          req.keys.forEach((key, i) => {
            // Don't clobber anything typed while the request was running.
            if (typeof out[i] === "string" && out[i].trim() && !store.val(lang, key).trim()) {
              store.set(lang, key, out[i], { auto: true });
              filled++;
            }
          });
          if (res.errors?.[lang]) failures.set(lang, res.errors[lang]);
        }
      } catch (err) {
        if (err.message === "Unauthorized") return (location.href = "/");
        for (const lang of req.langs) failures.set(lang, err.message);
      }
      done += req.keys.length * req.langs.length;
      changed(req.keys);
      toast(`Translating ${done} / ${total}…`, "info", true);
    }
  } finally {
    setBusy(false);
  }

  if (failures.size) {
    const [lang, msg] = failures.entries().next().value;
    toast(`Filled ${filled} of ${total}. Failed for ${[...failures.keys()].join(", ")} — ${lang}: ${msg}`, "error");
  } else {
    toast(`Auto-filled ${filled} translation${filled === 1 ? "" : "s"}. Review the purple ones before saving.`, "success");
  }
}

/* ── Save / discard / load ─────────────────────────────────────────────────── */
async function save() {
  const changes = store.changes();
  const createLangs = [...store.newLangs];
  const files = [...new Set([...createLangs, ...Object.keys(changes)])];
  const count = Object.keys(changes).reduce((n, l) => n + Object.keys(changes[l]).length, 0);
  if (!count && !createLangs.length) return;
  const unreviewed = store.unreviewedCount();
  const msg =
    `Write ${count} change${count === 1 ? "" : "s"} to ${files.length} file${files.length === 1 ? "" : "s"} ` +
    `(${files.map((l) => `${l}.json`).join(", ")}) in the CDN bucket?` +
    (store.deletedKeys.size
      ? `\n\nKeys removed from every file: ${[...store.deletedKeys].slice(0, 10).join(", ")}${store.deletedKeys.size > 10 ? `, +${store.deletedKeys.size - 10} more` : ""}.`
      : "") +
    (createLangs.length ? `\n\nNew file${createLangs.length === 1 ? "" : "s"} created: ${createLangs.map((l) => `${l}.json`).join(", ")}.` : "") +
    (unreviewed ? `\n\n${unreviewed} auto-translated value${unreviewed === 1 ? " has" : "s have"} not been reviewed yet.` : "") +
    `\n\nEmptied values are removed from their file.`;
  if (!confirm(msg)) return;

  setBusy(true);
  $("tr-save-btn").textContent = "Saving…";
  try {
    await api("POST", "/api/translations/save", { changes, createLangs });
    await load({ keepView: true });
    toast(
      `Saved ${count} change${count === 1 ? "" : "s"} to ${files.length} file${files.length === 1 ? "" : "s"}` +
        (createLangs.length ? ` (created ${createLangs.map((l) => `${l}.json`).join(", ")})` : "") +
        ".",
      "success"
    );
  } catch (err) {
    if (err.message === "Unauthorized") return (location.href = "/");
    toast(`Save failed: ${err.message}`, "error");
  } finally {
    setBusy(false);
  }
}

function discard() {
  const n = store.dirtyCount();
  const langsNote = store.newLangs.size ? ` (including new language${store.newLangs.size === 1 ? "" : "s"} ${[...store.newLangs].join(", ")})` : "";
  if (!n || !confirm(`Discard ${n} unsaved change${n === 1 ? "" : "s"}${langsNote}?`)) return;
  store.discard();
  ui.cols = ui.cols.filter((l) => store.langs.includes(l));
  if (!store.hasKey(ui.sel)) ui.sel = null;
  renderAll();
}

function showStatus(text, { retry = false } = {}) {
  $("tr-status").classList.remove("hidden");
  $("tr-status-text").textContent = text;
  $("tr-retry-btn").classList.toggle("hidden", !retry);
}

async function load({ keepView = false } = {}) {
  if (!keepView) showStatus("Loading translation files…");
  const data = await api("GET", "/api/translations");
  store.load(data);
  $("tr-provider").textContent = store.translator || "—";

  if (!keepView) {
    let saved = [];
    try {
      saved = JSON.parse(localStorage.getItem(COLS_STORAGE_KEY) || "[]");
    } catch {
      /* ignore */
    }
    ui.cols = saved.filter((l) => store.langs.includes(l));
    if (!ui.cols.length) ui.cols = store.langs.slice(0, 5);
  }
  if (!store.langs.length) {
    showStatus(`No <lang>.json files found under ${data.prefix}/ in bucket ${data.bucket}.`, { retry: true });
    return;
  }
  $("tr-status").classList.add("hidden");
  $("tr-app").classList.remove("hidden");
  for (const id of ["tr-add-btn", "tr-append-btn", "tr-langs-btn"]) $(id).disabled = false;
  renderAll();
}

/* ── Delete key ─────────────────────────────────────────────────────────────── */
let pendingDelete = null;

function openDeleteDialog(key) {
  if (ui.busy) return;
  pendingDelete = key;
  const files = store.langsWithKey(key);
  $("tr-delete-key").textContent = key;
  $("tr-delete-desc").innerHTML = files.length
    ? `It will be removed from <strong>${files.length} file${files.length === 1 ? "" : "s"}</strong>
       (${files.map((l) => `${esc(l)}.json`).join(", ")}) when you press <strong>Save changes</strong>.
       Until then, <strong>Discard</strong> brings it back.`
    : `This key hasn't been saved yet, so it is only removed from this editor.`;
  $("tr-delete-values").innerHTML = store.langs
    .filter((l) => store.val(l, key).trim())
    .map((l) => `<div class="tr-delete-val"><span class="tr-code">${esc(l)}</span><span dir="${isRtl(l) ? "rtl" : "ltr"}">${esc(store.val(l, key))}</span></div>`)
    .join("");
  $("tr-delete-modal").classList.remove("hidden");
  $("tr-delete-cancel").focus();
}

function closeDeleteDialog() {
  pendingDelete = null;
  $("tr-delete-modal").classList.add("hidden");
}

function confirmDelete() {
  const key = pendingDelete;
  if (!key) return;
  const idx = ui.list.indexOf(key);
  const saved = store.langsWithKey(key).length > 0;
  store.deleteKey(key);
  closeDeleteDialog();
  computeList();
  ui.sel = ui.list[Math.min(Math.max(idx, 0), ui.list.length - 1)] ?? null;
  renderAll();
  rowFor(ui.sel)?.scrollIntoView({ block: "nearest" });
  toast(saved ? `"${key}" will be deleted when you save.` : `Removed unsaved key "${key}".`, "info");
}

function bindDeleteDialog() {
  const overlay = $("tr-delete-modal");
  $("tr-delete-close").addEventListener("click", closeDeleteDialog);
  $("tr-delete-cancel").addEventListener("click", closeDeleteDialog);
  $("tr-delete-confirm").addEventListener("click", confirmDelete);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) closeDeleteDialog();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDeleteDialog();
  });
}

/* ── Events ────────────────────────────────────────────────────────────────── */
function bindEvents() {
  $("tr-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    ui.filter = b.dataset.filter;
    ui.limit = PAGE_SIZE;
    renderMeta();
    renderTable();
    renderPanel();
  });

  let searchTimer = null;
  $("tr-search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      ui.search = e.target.value;
      ui.limit = PAGE_SIZE;
      renderTable();
      renderPanel();
    }, 150);
  });

  $("tr-chips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-lang]");
    if (!b) return;
    const l = b.dataset.lang;
    ui.cols = ui.cols.includes(l) ? ui.cols.filter((c) => c !== l) : store.langs.filter((x) => ui.cols.includes(x) || x === l);
    localStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(ui.cols));
    renderChips();
    renderTable();
  });

  const tbody = $("tr-tbody");
  const keyOfRow = (el) => {
    const tr = el.closest("tr[data-i]");
    return tr ? ui.list[Number(tr.dataset.i)] : null;
  };
  tbody.addEventListener("click", (e) => {
    const k = keyOfRow(e.target);
    if (k) select(k);
  });
  tbody.addEventListener("focusin", (e) => {
    const k = keyOfRow(e.target);
    if (k) select(k);
  });
  tbody.addEventListener("input", (e) => {
    const input = e.target.closest("input.tr-cell");
    const k = input && keyOfRow(input);
    if (!k) return;
    store.set(input.dataset.lang, k, input.value);
    changed([k]);
  });

  $("tr-more-btn").addEventListener("click", () => {
    ui.limit += PAGE_SIZE;
    renderTable();
  });

  const panel = $("tr-panel");
  panel.addEventListener("input", (e) => {
    const ta = e.target.closest("textarea");
    const box = ta?.closest(".tr-plang");
    if (!box || !ui.sel) return;
    store.set(box.dataset.lang, ui.sel, ta.value);
    changed([ui.sel]);
  });
  panel.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || !ui.sel) return;
    const key = ui.sel;
    const lang = b.closest(".tr-plang")?.dataset.lang;
    switch (b.dataset.act) {
      case "prev":
        return step(-1);
      case "next":
        return step(1);
      case "fill":
        return translatePairs(store.missingPairs([key]));
      case "delete-key":
        return openDeleteDialog(key);
      case "accept-all":
        store.targetLangs.forEach((l) => store.accept(l, key));
        return changed([key]);
      case "accept":
        store.accept(lang, key);
        return changed([key]);
      case "copy":
        store.set(lang, key, store.val(store.sourceLang, key));
        return changed([key]);
      case "translate": {
        // Re-translate even if a value exists: clear it first so the result is applied.
        const before = store.val(lang, key);
        const wasAuto = store.isAuto(lang, key);
        store.set(lang, key, "");
        translatePairs([[key, lang]]).then(() => {
          if (!store.val(lang, key).trim() && before) {
            store.set(lang, key, before, { auto: wasAuto });
            changed([key]);
          }
        });
        return;
      }
    }
  });

  $("tr-fill-all-btn").addEventListener("click", () => {
    const pairs = store.missingPairs(store.keys);
    if (!pairs.length) return;
    if (!confirm(`Auto-fill ${pairs.length} missing translation${pairs.length === 1 ? "" : "s"} with ${store.translator}? Nothing is saved until you press Save changes.`)) return;
    translatePairs(pairs);
  });

  $("tr-save-btn").addEventListener("click", save);
  $("tr-discard-btn").addEventListener("click", discard);
  $("tr-retry-btn").addEventListener("click", () => start());

  window.addEventListener("beforeunload", (e) => {
    if (store.dirtyCount()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

/* ── Init ──────────────────────────────────────────────────────────────────── */
async function start() {
  try {
    const me = await api("GET", "/api/me");
    if (!me.authenticated) {
      location.href = "/";
      return;
    }
    await load();
  } catch (err) {
    if (err.message === "Unauthorized") {
      location.href = "/";
      return;
    }
    showStatus(`Couldn't load translations: ${err.message}`, { retry: true });
  }
}

bindEvents();
bindDeleteDialog();

initAddEntriesModal({
  store,
  openBtn: $("tr-add-btn"),
  onAdded: (keys, { translate }) => {
    ui.filter = "all";
    ui.search = "";
    $("tr-search").value = "";
    ui.limit = Math.max(PAGE_SIZE, store.keys.length);
    ui.sel = keys[0];
    renderAll();
    rowFor(keys[0])?.scrollIntoView({ block: "center" });
    if (translate) translatePairs(store.missingPairs(keys));
    else toast(`Added ${keys.length} key${keys.length === 1 ? "" : "s"}. Save to write them to the bucket.`, "success");
  },
});

initAppendJsonModal({
  store,
  openBtn: $("tr-append-btn"),
  onAppended: ({ results, newLangs }) => {
    // Show the columns of languages that were just added.
    if (newLangs.length) ui.cols = store.langs.filter((l) => ui.cols.includes(l) || newLangs.includes(l));
    renderAll();
    const parts = results.map(
      ({ lang, isNew, applied, skipped, newKeys }) =>
        `${lang}.json${isNew ? " (new)" : ""}: ${applied} staged` +
        (newKeys ? `, ${newKeys} new key${newKeys === 1 ? "" : "s"}` : "") +
        (skipped ? `, ${skipped} skipped` : "")
    );
    toast(`${parts.join(" · ")}. Save to write.`, "success");
  },
});

initLanguagesModal({
  store,
  openBtn: $("tr-langs-btn"),
  onAdd: (lang, { prefill }) => {
    store.addLang(lang);
    if (!ui.cols.includes(lang)) ui.cols = store.langs.filter((l) => ui.cols.includes(l) || l === lang);
    renderAll();
    const pairs = store.keys
      .filter((k) => store.val(store.sourceLang, k).trim())
      .map((k) => [k, lang]);
    if (prefill && pairs.length) translatePairs(pairs);
    else toast(`${langName(lang)} added. ${lang}.json is created when you save.`, "success");
  },
  onRemove: async (lang) => {
    if (store.isNewLang(lang)) {
      store.dropNewLang(lang);
      ui.cols = ui.cols.filter((l) => l !== lang);
      renderAll();
      toast(`Discarded new language ${lang}.`, "info");
      return;
    }
    const res = await api("DELETE", `/api/translations/languages/${encodeURIComponent(lang)}`);
    ui.cols = ui.cols.filter((l) => l !== lang);
    await load({ keepView: true });
    toast(`Removed ${lang}.json. Backup: ${res.backupKey}`, "success");
  },
});

start();
