/**
 * App RAG docs sync as a background job, independent of the release pipeline.
 * Started from the "Sync App RAG Docs" button or after a successful release.
 * The UI polls ragSyncState for the log drawer.
 */
import { getReleaseConfig } from "../../../config/releaseConfig.js";
import { buildRagDocsChatMessage, summarizeSourceResults, syncAppRagDocsFromBranch } from "./ragDocsSync.js";

export const ragSyncState = {
  status: "idle", // idle | running | success | error
  log: [],
  startedAt: null,
  finishedAt: null,
  meta: null, // { version, flavor, branch, sources, trigger }
  result: null,
  error: null,
};

export function isRagSyncRunning() {
  return ragSyncState.status === "running";
}

function append(line) {
  ragSyncState.log.push(line);
  console.log(`[rag-sync] ${line}`);
}

export async function postGoogleChatMessage(webhookUrl, payload) {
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

export function syncResponse(version, result, log) {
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

/**
 * Start the sync in the background. Throws if one is already running.
 * @param {{ version: string, flavor: string, branch: string, sources: string[], trigger?: "manual" | "release" }} meta
 */
export function startRagSyncJob({ version, flavor, branch, sources, trigger = "manual" }) {
  if (isRagSyncRunning()) throw new Error("A RAG docs sync is already running.");

  Object.assign(ragSyncState, {
    status: "running",
    log: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    meta: { version, flavor, branch, sources, trigger },
    result: null,
    error: null,
  });

  // Never rejects: failures land in ragSyncState.
  runRagSync(version, flavor, branch, sources, trigger);
  return ragSyncState.meta;
}

async function runRagSync(version, flavorId, branch, sources, trigger) {
  try {
    append(
      `${trigger === "release" ? "Post-release" : "Manual"} app RAG docs sync for v${version} [${flavorId} · ${branch}] ` +
        `(sources: ${sources.length ? sources.join(", ") : "none, CDN only"})`
    );
    const { ragDocs, googleChatRagDocsWebhookUrl } = getReleaseConfig();
    const result = await syncAppRagDocsFromBranch({ ...ragDocs, flavor: flavorId, branch }, version, sources, append);

    // Only prod syncs are announced; dev syncs stay quiet.
    if (flavorId !== "prod") {
      append("Dev flavor: not posting to Google Chat.");
    } else if (!googleChatRagDocsWebhookUrl) {
      append("Skipping app RAG docs Google Chat notification: GOOGLE_CHAT_RAG_DOCS_WEBHOOK_URL is not configured.");
    } else if (result.documents?.length) {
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
