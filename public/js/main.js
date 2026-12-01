import { api } from "./api.js";
import { checkAuth, initAuth, showLogin, showApp } from "./auth.js";
import { renderEnvList, updateHeaderDot } from "./render.js";
import { initLog, openLog, startLogPolling } from "./log.js";
import { initAddEnvModal, initRemoveEnvModal } from "./envManager.js";
import { initEnvVarsModal } from "./envVarsModal.js";

/* ── State ─────────────────────────────────────────────────────────────────── */
let statusData = {};
let branchCache = {};

/* ── Status ────────────────────────────────────────────────────────────────── */
async function loadStatus() {
  try {
    statusData = await api("GET", "/api/status");
    const deploying = Object.values(statusData).some((e) => e.deploy?.status === "deploying");
    updateHeaderDot(deploying);
    renderEnvList(statusData, branchCache, {
      onFetch: fetchBranches,
      onDeploy: deployBranch,
      onViewLog: (id) => openLog(id, statusData[id]?.label),
      onRemove: (id, label) => removeEnvModal.open(id, label),
      onEnvVars: (id, label) => envVarsModal.open(id, label),
    });
  } catch (err) {
    console.error("Status fetch failed:", err);
  }
}

/* ── Branches ──────────────────────────────────────────────────────────────── */
/** Used by each env card's branch selector Fetch button; cached so re-renders keep the list. */
async function fetchBranches(envId) {
  const data = await api("GET", `/api/branches/${envId}`);
  branchCache[envId] = { ...branchCache[envId], branches: data.branches, current: data.current };
  return branchCache[envId];
}

/* ── Deploy ────────────────────────────────────────────────────────────────── */
async function deployBranch(envId, branch, runBuildRunner = false, additionalFlags = "", flavor = "dev") {
  const label = statusData[envId]?.label || envId;
  const buildRunnerNote = runBuildRunner
    ? "\n\nWill run: build_runner clean → build_runner build → flutter build"
    : "\n\nWill run: flutter build (no build_runner)";
  const extraFlagsNote = additionalFlags ? `\nAdditional flags: ${additionalFlags}` : "";
  if (!confirm(`Deploy "${branch}" to ${label} as ${flavor.toUpperCase()}?${flavor === "prod" ? "\n\nPROD flavor built from the prod repo." : ""}${buildRunnerNote}${extraFlagsNote}\n\nThis will rsync to the server VM.`)) return;

  try {
    await api("POST", "/api/deploy", { envId, branch, runBuildRunner, additionalFlags, flavor });
    await loadStatus();
    setTimeout(() => {
      openLog(envId, label);
      startLogPolling(envId, loadStatus);
    }, 300);
  } catch (err) {
    alert("Deploy failed to start: " + err.message);
  }
}

/* ── Init ──────────────────────────────────────────────────────────────────── */
initAuth(() => { showApp(); loadStatus(); });
initLog(null);
initAddEnvModal(loadStatus);
const removeEnvModal = initRemoveEnvModal(loadStatus);
const envVarsModal   = initEnvVarsModal();

document.getElementById("refresh-btn").addEventListener("click", loadStatus);

(async () => {
  const authenticated = await checkAuth();
  if (authenticated) { showApp(); await loadStatus(); }
  else showLogin();
})();

setInterval(() => {
  if (!document.getElementById("app-screen").classList.contains("hidden")) {
    loadStatus();
  }
}, 30_000);
