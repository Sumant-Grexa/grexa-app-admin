/**
 * Reusable branch selector: custom dropdown with search + a Fetch button.
 * Used by the env cards and the Sync App RAG Docs modal.
 *
 *   const selector = createBranchSelector({
 *     loadBranches: async () => ({ branches: ["master", ...], current: "master" }),
 *     onChange: (branch) => { ... },
 *   });
 *   container.appendChild(selector.root);
 */

const CARET_SVG = `
  <svg class="selector-caret" viewBox="0 0 10 6" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

/** One document listener closes any open dropdown on an outside click. */
let outsideClickInstalled = false;
function installOutsideClickClose() {
  if (outsideClickInstalled) return;
  outsideClickInstalled = true;
  document.addEventListener("click", () => {
    document.querySelectorAll(".branch-dropdown:not(.hidden)").forEach((dd) => dd.classList.add("hidden"));
  });
}

/**
 * @param {object} options
 * @param {() => Promise<{ branches: string[], current?: string }>} options.loadBranches  called by Fetch
 * @param {(branch: string) => void} [options.onChange]  called when the selected branch changes
 * @param {string} [options.placeholder]
 * @param {boolean} [options.disabled]
 */
export function createBranchSelector({ loadBranches, onChange, placeholder = "— fetch branches —", disabled = false } = {}) {
  installOutsideClickClose();

  const root = document.createElement("div");
  root.className = "branch-picker";
  root.innerHTML = `
    <div class="branch-selector-wrap">
      <button type="button" class="selector-trigger">
        <span class="selector-display"></span>
        ${CARET_SVG}
      </button>
      <div class="branch-dropdown hidden">
        <div class="dropdown-search-wrap">
          <input type="text" class="dropdown-search" placeholder="Search branches..." autocomplete="off" spellcheck="false" />
        </div>
        <div class="dropdown-options"></div>
      </div>
    </div>
    <button type="button" class="btn-fetch">Fetch</button>
  `;

  const trigger = root.querySelector(".selector-trigger");
  const display = root.querySelector(".selector-display");
  const dropdown = root.querySelector(".branch-dropdown");
  const searchEl = root.querySelector(".dropdown-search");
  const optsEl = root.querySelector(".dropdown-options");
  const fetchBtn = root.querySelector(".btn-fetch");

  let value = "";
  let isDisabled = disabled;
  let isFetching = false;
  display.textContent = placeholder;

  function syncDisabled() {
    trigger.disabled = isDisabled || isFetching;
    fetchBtn.disabled = isDisabled || isFetching;
    if (trigger.disabled) dropdown.classList.add("hidden");
  }

  function markSelected() {
    Array.from(optsEl.children).forEach((o) => o.classList.toggle("selected", o.dataset.value === value));
  }

  function setValue(next, { silent = false } = {}) {
    const normalized = String(next || "");
    const changed = normalized !== value;
    value = normalized;
    display.textContent = value || placeholder;
    markSelected();
    if (changed && !silent) onChange?.(value);
  }

  function setBranches({ branches = [], current = "" } = {}) {
    optsEl.innerHTML = "";
    for (const name of branches) {
      const opt = document.createElement("div");
      opt.className = "branch-option" + (name === current ? " is-current" : "");
      opt.dataset.value = name;
      opt.textContent = name;
      optsEl.appendChild(opt);
    }
    // Keep the user's pick if it still exists, else fall back to the repo's current branch.
    if (value && branches.includes(value)) markSelected();
    else setValue(current || "");
  }

  function setDisabled(next) {
    isDisabled = Boolean(next);
    syncDisabled();
  }

  async function fetchBranches() {
    if (!loadBranches || isFetching) return;
    isFetching = true;
    syncDisabled();
    display.textContent = "Fetching...";
    try {
      setBranches(await loadBranches());
      display.textContent = value || placeholder;
    } catch {
      display.textContent = "Error — try again";
    } finally {
      isFetching = false;
      syncDisabled();
    }
  }

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    document.querySelectorAll(".branch-dropdown:not(.hidden)").forEach((dd) => {
      if (dd !== dropdown) dd.classList.add("hidden");
    });
    dropdown.classList.toggle("hidden");
    if (!dropdown.classList.contains("hidden")) {
      searchEl.value = "";
      Array.from(optsEl.children).forEach((o) => (o.style.display = ""));
      searchEl.focus();
    }
  });

  dropdown.addEventListener("click", (e) => e.stopPropagation());

  searchEl.addEventListener("input", () => {
    const q = searchEl.value.toLowerCase();
    Array.from(optsEl.children).forEach((o) => {
      o.style.display = o.dataset.value.toLowerCase().includes(q) ? "" : "none";
    });
  });

  searchEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dropdown.classList.add("hidden");
    if (e.key === "Enter") {
      // Enter picks the first visible match.
      e.preventDefault();
      const first = Array.from(optsEl.children).find((o) => o.style.display !== "none");
      if (first) {
        setValue(first.dataset.value);
        dropdown.classList.add("hidden");
      }
    }
  });

  optsEl.addEventListener("click", (e) => {
    const opt = e.target.closest(".branch-option");
    if (!opt) return;
    setValue(opt.dataset.value);
    dropdown.classList.add("hidden");
  });

  fetchBtn.addEventListener("click", (e) => {
    e.preventDefault();
    fetchBranches();
  });

  syncDisabled();

  return {
    root,
    getValue: () => value,
    setValue,
    setBranches,
    setDisabled,
    fetch: fetchBranches,
  };
}
