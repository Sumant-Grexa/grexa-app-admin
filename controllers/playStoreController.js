import { releaseState, runReleasePipeline } from "../services/release/pipeline.js";
import {
  buildRagDocsChatMessage,
  listRagSources,
  summarizeSourceResults,
  syncAppRagDocs,
  syncAppRagDocsFromBranch,
} from "../services/release/ragDocs/ragDocsSync.js";
import { getRagFlavor, resolveRagBranch } from "../services/release/ragDocs/flavors.js";
import { getBranches } from "../services/deployService.js";
import { getReleaseConfig } from "../config/releaseConfig.js";

const RELEASE_PASSWORD = process.env.RELEASE_PASSWORD;

function startRelease(req, res) {
  const { releasePassword, version, releaseNotes, platforms, android, ios, syncRagDocs, ragSources } = req.body;

  if (!RELEASE_PASSWORD || releasePassword !== RELEASE_PASSWORD) {
    return res.status(401).json({ error: "Invalid release password" });
  }

  if (releaseState.status === "running") {
    return res.status(409).json({ error: "A release is already in progress" });
  }

  if (!version) {
    return res.status(400).json({ error: "version is required" });
  }

  if (ragSources != null && !isStringArray(ragSources)) {
    return res.status(400).json({ error: "ragSources must be an array of source ids" });
  }

  if (!Array.isArray(platforms) || platforms.length === 0) {
    return res.status(400).json({ error: "At least one platform must be selected" });
  }

  if (platforms.includes("android")) {
    if (!android?.track) return res.status(400).json({ error: "android.track is required" });
    if (android?.userFraction == null) return res.status(400).json({ error: "android.userFraction is required" });
  }

  if (platforms.includes("ios")) {
    const valid = ["full", "phased", "manual"];
    if (!valid.includes(ios?.rolloutType)) {
      return res.status(400).json({ error: "ios.rolloutType must be 'full', 'phased', or 'manual'" });
    }
  }

  runReleasePipeline({
    version,
    releaseNotes:   releaseNotes ?? "",
    platforms,
    track:          android?.track ?? "production",
    userFraction:   Number(android?.userFraction ?? 10) / 100,
    iosReleaseType: ios?.rolloutType ?? "full",
    syncRagDocs:    syncRagDocs !== false,
    ragSources:     ragSources ?? [],
  });

  res.json({ ok: true, message: `Release v${version} started` });
}

function getReleaseStatus(_req, res) {
  res.json(releaseState);
}

function getReleaseLog(_req, res) {
  res.json({ log: releaseState.log, status: releaseState.status });
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Manual RAG docs sync runs in the background; the UI polls this state for the log drawer. */
const ragSyncState = {
  status: "idle", // idle | running | success | error
  log: [],
  startedAt: null,
  finishedAt: null,
  meta: null, // { version, flavor, branch, sources }
  result: null,
  error: null,
};

function appendRagSyncLog(line) {
  ragSyncState.log.push(line);
  console.log(`[rag-sync] ${line}`);
}

async function postGoogleChatMessage(webhookUrl, payload) {
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Google Chat webhook failed (${response.status}): ${text || response.statusText}`);
  }
}

function syncResponse(version, result, log) {
  return {
    ok: true,
    version,
    skipped: result.skipped,
    uploaded: result.uploaded,
    sources: result.sources,
    documents: result.documents,
    log,
  };
}

function getRagSources(req, res) {
  try {
    res.json({ sources: listRagSources(req.query.flavor || "prod") });
  } catch (error) {
    res.status(400).json({ error: error.message || String(error) });
  }
}

/** Branches of the app repo (FLUTTER_APP_REPO_PATH), for the dev-flavor RAG docs sync. */
async function getRagBranches(_req, res) {
  const { ragDocs } = getReleaseConfig();
  if (!ragDocs.repoPath) return res.status(500).json({ error: "Missing env var: FLUTTER_APP_REPO_PATH" });
  try {
    const { branches } = await getBranches(ragDocs.repoPath);
    res.json({ branches });
  } catch (error) {
    res.status(500).json({ error: `Could not list branches: ${error.message || String(error)}` });
  }
}

/**
 * Sync with inline config (no server env needed for R2 / sources).
 * Body: { releasePassword, version, localDocsDir, flavor?: "dev"|"prod", sources: ["beacon","bga"], sourceConfigs: { bga: {...} }, r2: {...}, notifyWebhookUrl? }
 */
async function testRagDocsSync(req, res) {
  const {
    releasePassword,
    version,
    localDocsDir,
    flavor = "prod",
    notifyWebhookUrl,
    sources = [],
    sourceConfigs = {},
    r2 = {},
  } = req.body || {};

  if (!RELEASE_PASSWORD || releasePassword !== RELEASE_PASSWORD) {
    return res.status(401).json({ error: "Invalid release password" });
  }
  if (!version) return res.status(400).json({ error: "version is required" });
  if (!localDocsDir) return res.status(400).json({ error: "localDocsDir is required" });
  if (!isStringArray(sources)) return res.status(400).json({ error: "sources must be an array of source ids" });

  const log = [];
  const append = (line) => {
    log.push(line);
    console.log(`[rag-test] ${line}`);
  };

  try {
    const ragConfig = { localDocsDir, flavor, r2: { sessionToken: null, ...r2 } };
    const result = await syncAppRagDocs(ragConfig, version, sources, append, sourceConfigs);

    if (notifyWebhookUrl && result.documents?.length) {
      await postGoogleChatMessage(notifyWebhookUrl, buildRagDocsChatMessage({ version, result }));
      append("Posted app RAG docs links to notifyWebhookUrl.");
    }

    return res.json(syncResponse(version, result, log));
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message || String(error), log });
  }
}

async function triggerRagDocsSync(req, res) {
  const { version, sources = [], flavor = "prod", branch } = req.body || {};

  if (releaseState.status === "running") {
    return res.status(409).json({ error: "A release is currently running. Try the RAG docs sync after it finishes." });
  }
  if (ragSyncState.status === "running") {
    return res.status(409).json({ error: "A RAG docs sync is already running." });
  }

  const normalizedVersion = String(version || "").trim().replace(/^v/i, "");
  if (!normalizedVersion) {
    return res.status(400).json({ error: "version is required" });
  }
  if (!isStringArray(sources)) {
    return res.status(400).json({ error: "sources must be an array of source ids" });
  }
  let flavorId;
  let resolvedBranch;
  try {
    flavorId = getRagFlavor(flavor).id;
    resolvedBranch = resolveRagBranch(flavorId, branch);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  Object.assign(ragSyncState, {
    status: "running",
    log: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    meta: { version: normalizedVersion, flavor: flavorId, branch: resolvedBranch, sources },
    result: null,
    error: null,
  });

  runManualRagSync(normalizedVersion, flavorId, resolvedBranch, sources);
  return res.status(202).json({ ok: true, message: "RAG docs sync started", meta: ragSyncState.meta });
}

async function runManualRagSync(version, flavorId, branch, sources) {
  const append = appendRagSyncLog;
  try {
    append(
      `Manual app RAG docs sync for v${version} [${flavorId} · ${branch}] (sources: ${sources.length ? sources.join(", ") : "none, CDN only"})`
    );
    const { ragDocs, googleChatRagDocsWebhookUrl } = getReleaseConfig();
    const result = await syncAppRagDocsFromBranch({ ...ragDocs, flavor: flavorId, branch }, version, sources, append);

    // Only prod syncs are announced; dev syncs stay quiet.
    if (flavorId !== "prod") {
      append("Dev flavor: not posting to Google Chat.");
    } else if (googleChatRagDocsWebhookUrl && result.documents?.length) {
      await postGoogleChatMessage(googleChatRagDocsWebhookUrl, buildRagDocsChatMessage({ version, result }));
      append("Posted app RAG docs links to Google Chat.");
    }

    ragSyncState.result = syncResponse(version, result, undefined);
    const summary = summarizeSourceResults(result.sources);
    const failed = Object.values(result.sources || {}).some((s) => s.status === "failed");
    ragSyncState.status = failed ? "error" : "success";
    if (failed) ragSyncState.error = summary;
    append(
      result.skipped
        ? "RAG docs sync skipped: no markdown docs found."
        : `${failed ? "✗" : "✓"} RAG docs sync finished: ${result.uploaded} uploaded to CDN${summary ? ` · ${summary}` : ""}`
    );
  } catch (error) {
    ragSyncState.error = error.message || String(error);
    ragSyncState.status = "error";
    append(`✗ RAG docs sync failed: ${ragSyncState.error}`);
  } finally {
    ragSyncState.finishedAt = new Date().toISOString();
  }
}

function getRagSyncStatus(_req, res) {
  res.json(ragSyncState);
}

export {
  startRelease,
  getReleaseStatus,
  getReleaseLog,
  getRagSources,
  getRagBranches,
  testRagDocsSync,
  triggerRagDocsSync,
  getRagSyncStatus,
};
