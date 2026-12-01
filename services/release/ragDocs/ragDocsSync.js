import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import fs from "node:fs/promises";
import {
  BUCKET_PREFIX,
  buildBucketKey,
  buildPublicFileUrl,
  collectDocEntries,
  findDuplicateDocCodes,
  sanitizeVersionPathSegment,
} from "./docEntries.js";
import { RAG_SOURCES, getRagSource } from "./sources/index.js";

const BATCH_SIZE = 10;
const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

function chunkBy(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function errorMessage(error) {
  return error?.message || String(error);
}

function resolveSourceConfig(source, overrides) {
  const base = source.getConfig();
  const override = overrides?.[source.id];
  return override ? { ...base, ...override } : base;
}

function defaultSelectedIds() {
  const raw = process.env.RAG_SYNC_SOURCES?.trim();
  if (!raw) return null;
  return new Set(raw.split(",").map((id) => id.trim()).filter(Boolean));
}

/** Source list for the UI: [{ id, label, available, defaultSelected, note }]. */
export function listRagSources() {
  const defaults = defaultSelectedIds();
  return RAG_SOURCES.map((source) => {
    const { available, note } = source.status(source.getConfig());
    return {
      id: source.id,
      label: source.label,
      available,
      defaultSelected: available && (defaults ? defaults.has(source.id) : true),
      note: note || null,
    };
  });
}

export function getRagSourceLabel(id) {
  return getRagSource(id)?.label || id;
}

function missingR2Config(r2) {
  const missing = [];
  if (!r2?.bucketName) missing.push("R2_BUCKET_NAME");
  if (!r2?.endpoint) missing.push("R2_S3_ENDPOINT");
  if (!r2?.accessKeyId) missing.push("R2_S3_ACCESS_KEY_ID");
  if (!r2?.secretAccessKey) missing.push("R2_S3_SECRET_ACCESS_KEY");
  if (!r2?.publicBaseUrl) missing.push("R2_PUBLIC_BASE_URL");
  return missing;
}

function createS3Client(r2) {
  return new S3Client({
    region: "auto",
    endpoint: r2.endpoint,
    forcePathStyle: false,
    credentials: {
      accessKeyId: r2.accessKeyId,
      secretAccessKey: r2.secretAccessKey,
      ...(r2.sessionToken ? { sessionToken: r2.sessionToken } : {}),
    },
  });
}

async function uploadToCdn(s3Client, r2, entries, appVersion, append) {
  const documents = [];
  for (const batch of chunkBy(entries, BATCH_SIZE)) {
    const uploaded = await Promise.all(
      batch.map(async (entry) => {
        const bucketKey = buildBucketKey(appVersion, entry.relativePath);
        await s3Client.send(
          new PutObjectCommand({
            Bucket: r2.bucketName,
            Key: bucketKey,
            Body: entry.content,
            ContentType: MARKDOWN_CONTENT_TYPE,
          })
        );
        return {
          relativePath: entry.relativePath,
          fileName: entry.fileName,
          title: entry.title,
          plan: entry.plan,
          bucketKey,
          fileUrl: buildPublicFileUrl(r2.publicBaseUrl, bucketKey),
        };
      })
    );
    documents.push(...uploaded);
    append(`CDN upload batch complete: ${uploaded.length} file(s)`);
  }
  return documents;
}

async function runSource(source, config, documents, appVersion, append) {
  const label = source.label;
  const { available, callsApi, note } = source.status(config);

  if (!available) {
    append(`${label}: skipped (${note}).`);
    return { label, status: "skipped", created: 0, note };
  }
  if (callsApi === false) {
    append(`${label}: skipped API call (${note}).`);
    return { label, status: "skipped", created: 0, note };
  }

  let created = 0;
  try {
    const ctx = await source.connect(config, (line) => append(`${label}: ${line}`));
    for (const batch of chunkBy(documents, BATCH_SIZE)) {
      await Promise.all(batch.map((doc) => source.publish(ctx, doc, appVersion)));
      created += batch.length;
      append(`${label}: created ${created}/${documents.length}`);
    }
    return { label, status: "ok", created };
  } catch (error) {
    append(`${label}: FAILED after ${created} document(s): ${errorMessage(error)}`);
    return { label, status: "failed", created, error: errorMessage(error) };
  }
}

/**
 * Upload support-agent-rag docs to the CDN once, then publish them to each selected source.
 * Sources are isolated: one failing does not stop the others.
 *
 * @param {object} ragConfig  { localDocsDir, r2: {bucketName, endpoint, accessKeyId, secretAccessKey, sessionToken, publicBaseUrl} }
 * @param {string} appVersion
 * @param {string[]} sourceIds  ids from the registry; empty → CDN upload only
 * @param {(line: string) => void} append
 * @param {object} [sourceConfigOverrides]  { [sourceId]: partial config } (used by the test endpoint)
 */
export async function syncAppRagDocs(ragConfig, appVersion, sourceIds, append, sourceConfigOverrides) {
  const missing = missingR2Config(ragConfig?.r2);
  if (!ragConfig?.localDocsDir) missing.unshift("FLUTTER_APP_REPO_PATH");
  if (missing.length) {
    throw new Error(`RAG docs sync config is incomplete. Missing: ${missing.join(", ")}`);
  }

  const docsDirStats = await fs.stat(ragConfig.localDocsDir).catch(() => null);
  if (!docsDirStats?.isDirectory()) {
    throw new Error(`RAG docs directory does not exist: ${ragConfig.localDocsDir}`);
  }

  const unknown = (sourceIds || []).filter((id) => !getRagSource(id));
  if (unknown.length) {
    throw new Error(`Unknown RAG source(s): ${unknown.join(", ")}`);
  }

  const entries = await collectDocEntries(ragConfig.localDocsDir);
  if (!entries.length) {
    append(`RAG docs sync skipped: no markdown files found in ${ragConfig.localDocsDir}`);
    return { skipped: true, uploaded: 0, documents: [], sources: {}, duplicateCodes: [] };
  }

  const duplicateCodes = findDuplicateDocCodes(entries);
  if (duplicateCodes.length) {
    append(`WARNING: ${duplicateCodes.length} doc code(s) are duplicated (code must be unique per app version):`);
    for (const { code, paths } of duplicateCodes) append(`  "${code}" ← ${paths.join(", ")}`);
  }

  const version = sanitizeVersionPathSegment(appVersion);
  append(`Uploading ${entries.length} doc(s) to CDN at ${BUCKET_PREFIX}/${version}/<relative-path>.md`);
  const documents = await uploadToCdn(createS3Client(ragConfig.r2), ragConfig.r2, entries, appVersion, append);

  const sources = {};
  if (!sourceIds?.length) {
    append("No RAG sources selected: CDN upload only.");
  }
  for (const id of sourceIds || []) {
    const source = getRagSource(id);
    sources[id] = await runSource(
      source,
      resolveSourceConfig(source, sourceConfigOverrides),
      documents,
      String(appVersion),
      append
    );
  }

  return { skipped: false, uploaded: documents.length, documents, sources, duplicateCodes };
}

/** One-line per-source summary, e.g. "Beacon: skipped (API off in code (CDN only)) · Business Growth Agent: 31 created". */
export function summarizeSourceResults(sources) {
  return Object.values(sources || {})
    .map((result) => {
      if (result.status === "ok") return `${result.label}: ${result.created} created`;
      if (result.status === "failed") return `${result.label}: failed (${result.error})`;
      return `${result.label}: skipped (${result.note})`;
    })
    .join(" · ");
}

export function buildRagDocsChatMessage({ version, result }) {
  const summary = summarizeSourceResults(result.sources);
  return {
    text: [
      `App RAG docs synced for v${version}`,
      ...(summary ? [summary] : []),
      ...(result.duplicateCodes?.length
        ? [
            `⚠️ Duplicate doc codes (must be unique per app version):`,
            ...result.duplicateCodes.map(({ code, paths }) => `  ${code} ← ${paths.join(", ")}`),
          ]
        : []),
      "",
      ...result.documents.map(
        (doc) => `• ${doc.title}${doc.plan ? ` [${doc.plan}]` : ""}: ${doc.fileUrl}`
      ),
    ].join("\n"),
  };
}
