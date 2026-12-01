import fs from "node:fs/promises";
import path from "node:path";

export const BUCKET_PREFIX = "support-agent-rag";
const EXCLUDED_ROOT_FILES = new Set(["readme.md"]);

/** Folder name under plans/ → plan value sent to sources. Unknown folders fall back to the folder name. */
const PLAN_FOLDER_TO_PLAN = Object.freeze({
  starter: "starter",
  gbp_only: "gbp",
});

function normalizeSlash(value) {
  return String(value || "").replace(/\\/g, "/");
}

export function sanitizeVersionPathSegment(appVersion) {
  const cleaned = String(appVersion || "")
    .trim()
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!cleaned) {
    throw new Error("RAG docs sync requires a valid app version.");
  }
  return cleaned;
}

function normalizeRelativeMarkdownPath(relativePath) {
  const normalized = normalizeSlash(relativePath).replace(/^\/+/, "").replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) {
    throw new Error(`RAG docs sync found an invalid markdown relative path: "${relativePath}"`);
  }
  if (path.extname(parts[parts.length - 1]).toLowerCase() !== ".md") {
    throw new Error(`RAG docs sync expected a markdown file but got: ${relativePath}`);
  }
  return parts.join("/");
}

/** CDN key always mirrors the on-disk relative path (real file name), never the parsed title. */
export function buildBucketKey(appVersion, relativePath) {
  return `${BUCKET_PREFIX}/${sanitizeVersionPathSegment(appVersion)}/${normalizeRelativeMarkdownPath(relativePath)}`;
}

function encodePathForUrl(key) {
  return key.split("/").map((part) => encodeURIComponent(part)).join("/");
}

export function buildPublicFileUrl(publicBaseUrl, bucketKey) {
  const normalizedBase = String(publicBaseUrl || "").trim().replace(/\/+$/, "");
  if (!normalizedBase) {
    throw new Error("Missing R2 public base URL for RAG docs.");
  }
  return `${normalizedBase}/${encodePathForUrl(bucketKey)}`;
}

/** Title = first non-empty line with leading '#'s stripped. Falls back to the file name without extension. */
export function parseTitle(content, fileName) {
  const firstLine = String(content || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  const title = (firstLine || "").replace(/^#+\s*/, "").trim();
  return title || path.basename(fileName, path.extname(fileName));
}

/** Doc code for BGA: relative path without ".md", "/" → "_". e.g. plans/gbp_only/access-scope.md → plans_gbp_only_access-scope */
export function docCodeForRelativePath(relativePath) {
  return normalizeSlash(relativePath)
    .split("/")
    .filter(Boolean)
    .join("_")
    .replace(/\.md$/i, "");
}

/**
 * BGA requires `code` to be unique per app version. Two paths can flatten to the same code
 * (a_b/c.md and a/b_c.md → a_b_c); report them without stopping the sync.
 * @returns {Array<{code: string, paths: string[]}>}
 */
export function findDuplicateDocCodes(entries) {
  const pathsByCode = new Map();
  for (const entry of entries) {
    const code = docCodeForRelativePath(entry.relativePath);
    pathsByCode.set(code, [...(pathsByCode.get(code) || []), entry.relativePath]);
  }
  return [...pathsByCode]
    .filter(([, paths]) => paths.length > 1)
    .map(([code, paths]) => ({ code, paths }));
}

/** plans/<folder>/... → mapped plan value; anything else → null (no plan). */
export function planForRelativePath(relativePath) {
  const parts = normalizeSlash(relativePath).split("/").filter(Boolean);
  if (parts.length < 3 || parts[0] !== "plans") return null;
  const folder = parts[1];
  return PLAN_FOLDER_TO_PLAN[folder] || folder;
}

/**
 * Walk the docs dir and build one entry per markdown file (excluding the root README).
 * @returns {Promise<Array<{absolutePath, relativePath, fileName, title, plan, content}>>}
 */
export async function collectDocEntries(rootDir) {
  const entries = [];

  async function walk(currentDir) {
    const dirents = await fs.readdir(currentDir, { withFileTypes: true });
    for (const dirent of dirents) {
      const absolutePath = path.join(currentDir, dirent.name);
      if (dirent.isDirectory()) {
        await walk(absolutePath);
        continue;
      }
      if (!dirent.isFile() || path.extname(dirent.name).toLowerCase() !== ".md") continue;

      const relativePath = normalizeSlash(path.relative(rootDir, absolutePath));
      if (!relativePath.includes("/") && EXCLUDED_ROOT_FILES.has(relativePath.toLowerCase())) continue;

      const content = await fs.readFile(absolutePath);
      entries.push({
        absolutePath,
        relativePath,
        fileName: dirent.name,
        title: parseTitle(content.toString("utf8"), dirent.name),
        plan: planForRelativePath(relativePath),
        content,
      });
    }
  }

  await walk(rootDir);
  entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return entries;
}
