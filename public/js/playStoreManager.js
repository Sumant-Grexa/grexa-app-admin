import { startRelease, triggerRagDocsSync, getRagSources, getRagBranches, getReleaseLog } from "./playStoreApi.js";
import { openReleaseLog, startReleaseLogPolling } from "./log.js";

/* ── Module-level state ─────────────────────────────────────────────────────── */
let releaseLogPollActive = false;

/* ── Helpers ────────────────────────────────────────────────────────────────── */
function setStatusBadge(status) {
  const badge = document.getElementById("ps-status-badge");
  if (!badge) return;

  badge.className = "deploy-badge";

  switch (status) {
    case "idle":
      badge.classList.add("idle");
      badge.textContent = "IDLE";
      break;
    case "running":
      badge.classList.add("deploying");
      badge.textContent = "RELEASING";
      break;
    case "success":
      badge.classList.add("success");
      badge.textContent = "SUCCESS";
      break;
    case "error":
      badge.classList.add("error");
      badge.textContent = "ERROR";
      break;
    default:
      badge.classList.add("idle");
      badge.textContent = "IDLE";
  }
}

function setButtonRunning(running) {
  const releaseBtn = document.getElementById("ps-release-btn");
  if (!releaseBtn) return;
  if (running) {
    releaseBtn.disabled = true;
    releaseBtn.textContent = "Releasing…";
  } else {
    releaseBtn.disabled = false;
    releaseBtn.textContent = "⚠ Release";
  }
}

function setRagModalSubmitRunning(running) {
  const btn = document.getElementById("rag-doc-sync-submit");
  if (!btn) return;
  btn.disabled = running;
  btn.textContent = running ? "Syncing…" : "Sync App RAG Docs";
}

function showRagModalMessage(msg, isError) {
  const el = document.getElementById("rag-doc-sync-error");
  if (!el) return;
  el.textContent = msg;
  el.style.color = isError ? "#d32f2f" : "#2e7d32";
  el.classList.remove("hidden");
}

function hideRagModalMessage() {
  const el = document.getElementById("rag-doc-sync-error");
  if (!el) return;
  el.classList.add("hidden");
  el.textContent = "";
  el.style.color = "";
}

/* ── RAG source checkboxes (built from GET /rag-sources) ────────────────────── */
function renderRagSources(containerId, sources) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.replaceChildren();

  if (!sources.length) {
    const empty = document.createElement("span");
    empty.className = "rag-source-note";
    empty.textContent = "No sources registered (CDN upload only).";
    container.appendChild(empty);
    return;
  }

  for (const source of sources) {
    const inputId = `${containerId}-${source.id}`;
    const row = document.createElement("div");
    row.className = `rag-source-row${source.available ? "" : " unavailable"}`;

    const label = document.createElement("label");
    label.className = "ps-platform-label";
    label.htmlFor = inputId;

    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = inputId;
    input.value = source.id;
    input.dataset.ragSource = "true";
    input.checked = Boolean(source.defaultSelected);
    input.disabled = !source.available;

    const text = document.createElement("span");
    text.textContent = source.label;
    label.append(input, text);
    row.appendChild(label);

    if (source.note) {
      const note = document.createElement("span");
      note.className = "rag-source-note";
      note.textContent = source.note;
      row.appendChild(note);
    }
    container.appendChild(row);
  }
}

async function loadRagSources(containerId, flavor = "prod") {
  try {
    const { sources } = await getRagSources(flavor);
    renderRagSources(containerId, Array.isArray(sources) ? sources : []);
  } catch (err) {
    const container = document.getElementById(containerId);
    if (container) container.textContent = `Could not load sources: ${err.message || err}`;
  }
}

function selectedRagSources(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return [];
  return Array.from(container.querySelectorAll("input[data-rag-source]:checked:not(:disabled)")).map(
    (input) => input.value
  );
}

/* ── RAG sync flavor + branch (dev: pick a branch, prod: always master) ────────── */
const PROD_BRANCH = "master";
let ragBranchesLoaded = false;
let lastDevBranch = "";

function selectedRagFlavor() {
  return document.querySelector('input[name="rag-sync-flavor"]:checked')?.value || "prod";
}

async function loadRagBranches() {
  if (ragBranchesLoaded) return;
  const hint = document.getElementById("rag-sync-branch-hint");
  const list = document.getElementById("rag-sync-branch-options");
  if (hint) hint.textContent = "Loading branches...";
  try {
    const { branches } = await getRagBranches();
    if (list) {
      list.innerHTML = "";
      for (const name of branches || []) {
        const option = document.createElement("option");
        option.value = name;
        list.appendChild(option);
      }
    }
    ragBranchesLoaded = true;
    if (hint) hint.textContent = `${(branches || []).length} branches. Docs are read from docs/support-agent-rag on this branch.`;
  } catch (err) {
    if (hint) hint.textContent = `Could not load branches (${err.message || err}). You can still type a branch name.`;
  }
}

function applyRagFlavor() {
  const flavor = selectedRagFlavor();
  const input = document.getElementById("rag-sync-branch");
  const hint = document.getElementById("rag-sync-branch-hint");
  if (input) {
    if (flavor === "prod") {
      if (!input.disabled) lastDevBranch = input.value.trim();
      input.value = PROD_BRANCH;
      input.disabled = true;
      if (hint) hint.textContent = "Prod always uses master. Uploads to support-agent-rag/ and the prod sources.";
    } else {
      input.disabled = false;
      input.value = lastDevBranch;
      if (hint) hint.textContent = "Pick a branch. Uploads to support-agent-rag-dev/ and the dev sources.";
      loadRagBranches();
      input.focus();
    }
  }
  loadRagSources("rag-sync-sources", flavor);
}

function describeRagSyncResult(result) {
  const parts = [`Uploaded ${Number(result?.uploaded || 0)} doc(s) to CDN`];
  let hasFailure = false;
  for (const source of Object.values(result?.sources || {})) {
    if (source.status === "ok") parts.push(`${source.label}: ${source.created} created`);
    else if (source.status === "failed") {
      hasFailure = true;
      parts.push(`${source.label}: failed (${source.error})`);
    } else parts.push(`${source.label}: skipped (${source.note})`);
  }
  return { text: parts.join(" · "), hasFailure };
}

function showError(msg) {
  const el = document.getElementById("ps-error");
  if (!el) return;
  el.textContent = msg;
  el.style.color = "#d32f2f";
  el.classList.remove("hidden");
}

function hideError() {
  const el = document.getElementById("ps-error");
  if (!el) return;
  el.classList.add("hidden");
  el.textContent = "";
  el.style.color = "";
}

function startPolling(version) {
  if (releaseLogPollActive) return;
  releaseLogPollActive = true;

  openReleaseLog(version ? `App Release v${version}` : "App Release").catch(() => {});

  startReleaseLogPolling(async (data) => {
    releaseLogPollActive = false;
    const finalData = data || (await getReleaseLog().catch(() => null));
    setStatusBadge(finalData?.status || "error");
    setButtonRunning(false);
  });
}

/* ── Init ───────────────────────────────────────────────────────────────────── */
export function initPlayStoreManager() {
  /* Sync App RAG Docs modal open/close */
  const ragModal = document.getElementById("rag-doc-sync-modal");
  const ragForm = document.getElementById("rag-doc-sync-form");
  const closeRagModal = () => ragModal?.classList.add("hidden");
  document.getElementById("rag-doc-sync-open-btn")?.addEventListener("click", () => {
    hideRagModalMessage();
    ragModal?.classList.remove("hidden");
    applyRagFlavor();
  });
  document.querySelectorAll('input[name="rag-sync-flavor"]').forEach((radio) =>
    radio.addEventListener("change", applyRagFlavor)
  );
  document.getElementById("rag-doc-sync-close")?.addEventListener("click", closeRagModal);
  document.getElementById("rag-doc-sync-cancel")?.addEventListener("click", closeRagModal);
  ragModal?.addEventListener("click", (e) => {
    if (e.target === ragModal) closeRagModal();
  });
  ragForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideRagModalMessage();

    const version = (document.getElementById("rag-sync-version")?.value || "").trim();
    if (!version) {
      showRagModalMessage("Version is required", true);
      return;
    }

    const flavor = selectedRagFlavor();
    const branch = flavor === "prod" ? PROD_BRANCH : (document.getElementById("rag-sync-branch")?.value || "").trim();
    if (!branch) {
      showRagModalMessage("Branch is required for Dev", true);
      return;
    }
    if (flavor === "dev") lastDevBranch = branch;

    const sources = selectedRagSources("rag-sync-sources");
    setRagModalSubmitRunning(true);
    try {
      const result = await triggerRagDocsSync({ version, sources, flavor, branch });
      if (result?.skipped) {
        showRagModalMessage("App RAG docs sync skipped: no markdown docs found.", true);
      } else {
        const { text, hasFailure } = describeRagSyncResult(result);
        showRagModalMessage(text, hasFailure);
      }
      await openReleaseLog(`App RAG Docs Sync v${version} (${flavor} · ${branch})`);
    } catch (err) {
      showRagModalMessage(err.message || "Failed to sync app RAG docs", true);
    } finally {
      setRagModalSubmitRunning(false);
    }
  });

  /* Release App modal open/close */
  const modal = document.getElementById("release-app-modal");
  document.getElementById("release-app-btn")?.addEventListener("click", async () => {
    modal?.classList.remove("hidden");
    loadRagSources("ps-rag-sources");
    try {
      const data = await getReleaseLog();
      setStatusBadge(data.status || "idle");
      if (data.status === "running") {
        setButtonRunning(true);
        startPolling();
      } else {
        setButtonRunning(false);
      }
      if (Array.isArray(data.log) && data.log.length > 0) {
        await openReleaseLog("App Release");
      }
    } catch {
      setStatusBadge("idle");
      setButtonRunning(false);
    }
  });
  document.getElementById("release-app-close")?.addEventListener("click", () => {
    modal?.classList.add("hidden");
  });
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });

  /* Android checkbox → show/hide android fields */
  const androidCheckbox = document.getElementById("ps-android");
  const androidFields = document.getElementById("ps-android-fields");
  if (androidCheckbox && androidFields) {
    androidCheckbox.addEventListener("change", () => {
      if (androidCheckbox.checked) {
        androidFields.classList.remove("hidden");
      } else {
        androidFields.classList.add("hidden");
      }
    });
  }

  /* iOS checkbox → show/hide iOS fields */
  const iosCheckbox = document.getElementById("ps-ios");
  const iosFields = document.getElementById("ps-ios-fields");
  if (iosCheckbox && iosFields) {
    iosCheckbox.addEventListener("change", () => {
      if (iosCheckbox.checked) {
        iosFields.classList.remove("hidden");
      } else {
        iosFields.classList.add("hidden");
      }
    });
  }

  /* RAG sync checkbox → enable/disable the source list */
  const ragSyncCheckbox = document.getElementById("ps-sync-rag-docs");
  const ragSourceList = document.getElementById("ps-rag-sources");
  ragSyncCheckbox?.addEventListener("change", () => {
    ragSourceList?.classList.toggle("disabled", !ragSyncCheckbox.checked);
  });

  /* Form submit */
  const form = document.getElementById("ps-release-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideError();

    /* Collect platforms */
    const platforms = [];
    if (androidCheckbox && androidCheckbox.checked) platforms.push("android");
    if (iosCheckbox && iosCheckbox.checked) platforms.push("ios");
    const webCheckbox = document.getElementById("ps-web");
    if (webCheckbox && webCheckbox.checked) platforms.push("web");

    /* Build payload */
    const releasePassword = (document.getElementById("ps-password")?.value || "").trim();
    const version = (document.getElementById("ps-version")?.value || "").trim();
    const releaseNotes = (document.getElementById("ps-notes")?.value || "").trim();
    const syncRagDocs = Boolean(ragSyncCheckbox?.checked);
    const ragSources = syncRagDocs ? selectedRagSources("ps-rag-sources") : [];

    if (!version) {
      showError("Version is required");
      return;
    }

    const payload = { releasePassword, version, platforms, releaseNotes, syncRagDocs, ragSources };

    /* Android-specific fields */
    if (platforms.includes("android")) {
      const track = document.getElementById("ps-track")?.value || "production";
      const userFractionRaw = document.getElementById("ps-rollout")?.value;
      const userFraction = userFractionRaw ? parseInt(userFractionRaw, 10) : 10;
      payload.android = { track, userFraction };
    }

    /* iOS-specific fields */
    if (platforms.includes("ios")) {
      const rolloutTypeEl = document.querySelector("input[name='ios-rollout-type']:checked");
      const rolloutType = rolloutTypeEl ? rolloutTypeEl.value : "full";
      payload.ios = { rolloutType };
    }

    setStatusBadge("running");
    setButtonRunning(true);

    try {
      await startRelease(payload);
      startPolling(version);
    } catch (err) {
      showError(err.message || "Failed to start release");
      setStatusBadge("error");
      setButtonRunning(false);
    }
  });
}

/* ── Auto-init (module scripts are deferred, DOM is ready) ──────────────────── */
initPlayStoreManager();
