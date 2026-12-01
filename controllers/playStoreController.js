import { releaseState, runReleasePipeline } from "../services/release/pipeline.js";
import {
  buildRagDocsChatMessage,
  listRagSources,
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

function appendRagSyncLog(localLog, line) {
  const formatted = `[rag-sync] ${line}`;
  localLog.push(formatted);
  if (!Array.isArray(releaseState.log)) releaseState.log = [];
  releaseState.log.push(formatted);
  console.log(`[release] ${formatted}`);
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

  const log = [];
  const append = (line) => appendRagSyncLog(log, line);

  try {
    append(
      `Manual app RAG docs sync requested for v${normalizedVersion} [${flavorId} · ${resolvedBranch}] (sources: ${sources.length ? sources.join(", ") : "none, CDN only"})`
    );
    const { ragDocs, googleChatRagDocsWebhookUrl } = getReleaseConfig();
    const result = await syncAppRagDocsFromBranch(
      { ...ragDocs, flavor: flavorId, branch: resolvedBranch },
      normalizedVersion,
      sources,
      append
    );

    if (googleChatRagDocsWebhookUrl && result.documents?.length) {
      await postGoogleChatMessage(
        googleChatRagDocsWebhookUrl,
        buildRagDocsChatMessage({ version: normalizedVersion, result })
      );
      append("Posted app RAG docs links to Google Chat.");
    }

    return res.json(syncResponse(normalizedVersion, result, log));
  } catch (error) {
    append(`Manual app RAG docs sync failed: ${error.message || String(error)}`);
    return res.status(500).json({ ok: false, error: error.message || String(error), log });
  }
}

export {
  startRelease,
  getReleaseStatus,
  getReleaseLog,
  getRagSources,
  getRagBranches,
  testRagDocsSync,
  triggerRagDocsSync,
};
