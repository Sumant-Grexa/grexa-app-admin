import { createBranchSelector } from "./branchSelector.js";

export function timeAgo(iso) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

export function esc(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function badgeHTML(deploy) {
  if (!deploy) return `<span class="deploy-badge idle">IDLE</span>`;
  const labels = { deploying: "DEPLOYING", success: "LIVE", error: "FAILED" };
  return `<span class="deploy-badge ${deploy.status}">${labels[deploy.status] ?? deploy.status.toUpperCase()}</span>`;
}

function stateClass(deploy) {
  return deploy ? `${deploy.status}-state` : "";
}

export function updateHeaderDot(deploying) {
  const dot = document.getElementById("header-status-dot");
  dot.className = "status-dot " + (deploying ? "deploying" : "idle");
}

/** Per-env deploy flavor choice ("dev" | "prod"), kept across re-renders. */
const flavorChoice = {};

export function getFlavor(envId) {
  return flavorChoice[envId] || "dev";
}

/**
 * @param {Record<string, any>} data
 * @param {Record<string, { branches: string[], current: string, selected?: string }>} branchCache
 *   per-env fetched branches + the user's pick, kept across re-renders
 * @param {{ onFetch, onDeploy, onViewLog, onRemove, onEnvVars }} callbacks
 *   onFetch(envId) must resolve to { branches, current }
 */
export function renderEnvList(data, branchCache, { onFetch, onDeploy, onViewLog, onRemove, onEnvVars }) {
  const list = document.getElementById("env-list");
  list.innerHTML = "";

  for (const [id, env] of Object.entries(data)) {
    const deploy = env.deploy;
    const isDeploying = deploy?.status === "deploying";
    const branch = env.currentBranch || "unknown";
    const isDevEnv = env.flavor === "dev";
    const prodAllowed = !!env.prodWebDeploy?.enabled;
    if (!prodAllowed || isDeploying) flavorChoice[id] = isDeploying ? flavorChoice[id] : "dev";
    const selectedFlavor = flavorChoice[id] || "dev";

    const card = document.createElement("div");
    card.className = `env-card ${stateClass(deploy)}`;
    card.id = `item-${id}`;

    card.innerHTML = `
      <div class="card-header">
        <div class="card-title-row">
          <span class="env-name">${esc(env.label)}</span>
          ${badgeHTML(deploy)}
        </div>
        <div class="card-actions-top">
          <button class="btn-env-vars" id="envvars-${id}" title="Edit .env files">.env</button>
          <button class="btn-remove-env" id="remove-${id}" title="Remove environment" aria-label="Remove ${esc(env.label)}">&#x2715;</button>
        </div>
      </div>

      <div class="card-branch-row">
        <svg class="card-branch-icon" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <circle cx="5" cy="4" r="1.5" stroke="currentColor" stroke-width="1.4"/>
          <circle cx="11" cy="4" r="1.5" stroke="currentColor" stroke-width="1.4"/>
          <circle cx="5" cy="12" r="1.5" stroke="currentColor" stroke-width="1.4"/>
          <path d="M5 5.5v5M11 5.5c0 2-1.5 4-6 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
        </svg>
        <span class="card-branch" id="branch-live-${id}" title="${esc(branch)}">${esc(branch)}</span>
      </div>

      <div class="card-commit-row">
        ${env.lastCommit ? `
          <svg class="card-author-icon" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="8" cy="5.5" r="2.5" stroke="currentColor" stroke-width="1.4"/>
            <path d="M2.5 13c0-3 2-4.5 5.5-4.5s5.5 1.5 5.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          </svg>
          <span class="card-author" title="${esc(env.lastCommit.author)}">${esc(env.lastCommit.author)}</span>
          <span class="card-dot">·</span>
          <span class="card-hash">${esc(env.lastCommit.hash)}</span>
        ` : ""}
      </div>

      <div class="card-time">
        ${deploy
        ? deploy.status === "deploying"
          ? `<span class="time-deploying">⬤ Deploying · started ${timeAgo(deploy.startedAt)}</span>`
          : `Last deploy <strong>${timeAgo(deploy.finishedAt)}</strong>`
        : '<span class="time-none">No deploys yet</span>'}
      </div>

      <div class="card-deploy-row" id="branch-slot-${id}"></div>

      <div class="card-flavor-row">
        <label class="flavor-label">
          <input type="radio" name="flavor-${id}" value="dev" ${selectedFlavor === "dev" ? "checked" : ""} ${isDeploying ? "disabled" : ""} /> Dev
        </label>
        <label class="flavor-label" title="${prodAllowed ? "Build the prod repo/flavor and deploy to this env" : "Prod deploy is not enabled for this env"}">
          <input type="radio" name="flavor-${id}" value="prod" ${selectedFlavor === "prod" ? "checked" : ""} ${!prodAllowed || isDeploying ? "disabled" : ""} /> Prod
        </label>
      </div>

      ${isDevEnv ? `
      <div class="card-flags-row">
        <input
          type="text"
          id="extra-flags-${id}"
          class="deploy-flags-input"
          placeholder="Additional flags (dev only), e.g. --release --source-maps"
          ${isDeploying ? "disabled" : ""}
        />
      </div>` : ""}

      <div class="card-footer-row">
        <label class="build-runner-label" title="Run dart run build_runner clean + build before flutter build">
          <input type="checkbox" id="build-runner-${id}" class="build-runner-checkbox" ${isDeploying ? "disabled" : ""} />
          build_runner
        </label>
        <div class="card-footer-right">
          ${deploy ? `<button class="btn-view-log" id="log-${id}">Log</button>` : ""}
          <button class="btn-deploy" id="deploy-${id}" disabled>
            ${isDeploying ? "Deploying…" : "Deploy"}
          </button>
        </div>
      </div>
    `;

    list.appendChild(card);

    // ── Branch selector ──────────────────────────────────────────────────────
    const deployBtn = document.getElementById(`deploy-${id}`);
    const selector = createBranchSelector({
      disabled: isDeploying,
      loadBranches: () => onFetch(id),
      onChange: (value) => {
        if (branchCache[id]) branchCache[id].selected = value;
        deployBtn.disabled = !value || isDeploying;
      },
    });
    document.getElementById(`branch-slot-${id}`).appendChild(selector.root);
    if (branchCache[id]) {
      const saved = branchCache[id].selected; // read first: setBranches fires onChange
      selector.setBranches(branchCache[id]);
      if (saved && branchCache[id].branches.includes(saved)) selector.setValue(saved);
    }

    card.querySelectorAll(`input[name="flavor-${id}"]`).forEach((r) =>
      r.addEventListener("change", () => { flavorChoice[id] = r.value; })
    );

    deployBtn.addEventListener("click", () => {
      const b = selector.getValue();
      const runBuildRunner = document.getElementById(`build-runner-${id}`)?.checked ?? false;
      const flavor = getFlavor(id);
      const additionalFlags = isDevEnv && flavor === "dev"
        ? (document.getElementById(`extra-flags-${id}`)?.value?.trim() ?? "")
        : "";
      if (b) onDeploy(id, b, runBuildRunner, additionalFlags, flavor);
    });

    const logBtn = document.getElementById(`log-${id}`);
    if (logBtn) logBtn.addEventListener("click", () => onViewLog(id));

    const removeBtn = document.getElementById(`remove-${id}`);
    if (removeBtn) removeBtn.addEventListener("click", () => onRemove && onRemove(id, env.label));

    const envVarsBtn = document.getElementById(`envvars-${id}`);
    if (envVarsBtn) envVarsBtn.addEventListener("click", () => onEnvVars && onEnvVars(id, env.label));
  }
}
