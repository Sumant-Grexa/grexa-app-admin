import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getTranslationsConfig } from "../../config/translationsConfig.js";

/*
 * Reads and writes <prefix>/<lang>.json in the CDN bucket.
 *
 * Files may be flat ({"a.b": "x"}) or nested ({"a": {"b": "x"}}). The editor always
 * works on flat dot-joined keys; on save we patch the file in its own shape, keeping
 * key order, indentation and any non-string values untouched.
 */

const LANG_RE = /^[A-Za-z0-9_-]{1,20}$/;
// Stricter shape for languages created from the editor: "fr", "pt_BR", "zh-Hant".
const NEW_LANG_RE = /^[a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})?$/;
const REMOVED_FOLDER = "_removed";

let cachedClient = null;
let cachedClientKey = null;

function getClient(config) {
  const key = `${config.endpoint}|${config.accessKeyId}`;
  if (!cachedClient || cachedClientKey !== key) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle: false,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
      },
    });
    cachedClientKey = key;
  }
  return cachedClient;
}

export function isValidLang(lang) {
  return typeof lang === "string" && LANG_RE.test(lang);
}

export function isValidNewLang(lang) {
  return typeof lang === "string" && NEW_LANG_RE.test(lang);
}

function objectKey(config, lang) {
  return `${config.prefix}/${lang}.json`;
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function detectIndent(text) {
  const m = text.match(/\n([ \t]+)"/);
  if (!m) return text.includes("\n") ? 2 : 0;
  return m[1].startsWith("\t") ? "\t" : m[1].length;
}

/** Flattens string leaves to dot-joined keys. Non-string leaves are not editable and are skipped. */
function flattenStrings(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else if (isPlainObject(v)) flattenStrings(v, key, out);
  }
  return out;
}

function isNested(obj) {
  return Object.values(obj).some(isPlainObject);
}

/** Path of a flat key inside a file: nested files split on dots, flat files keep the key whole. */
function pathFor(obj, nested, key) {
  if (!nested || Object.prototype.hasOwnProperty.call(obj, key)) return [key];
  return key.split(".");
}

function setPath(obj, path, value) {
  let node = obj;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isPlainObject(node[path[i]])) node[path[i]] = {};
    node = node[path[i]];
  }
  node[path[path.length - 1]] = value;
}

function deletePath(obj, path) {
  const stack = [];
  let node = obj;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isPlainObject(node[path[i]])) return;
    stack.push([node, path[i]]);
    node = node[path[i]];
  }
  delete node[path[path.length - 1]];
  // Drop objects the delete left empty.
  for (let i = stack.length - 1; i >= 0; i--) {
    const [parent, k] = stack[i];
    if (Object.keys(parent[k]).length === 0) delete parent[k];
    else break;
  }
}

async function bodyToString(body) {
  if (typeof body?.transformToString === "function") return body.transformToString("utf-8");
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString("utf-8");
}

async function readRaw(config, lang) {
  const res = await getClient(config).send(
    new GetObjectCommand({ Bucket: config.bucket, Key: objectKey(config, lang) })
  );
  const text = await bodyToString(res.Body);
  let json;
  try {
    json = text.trim() ? JSON.parse(text) : {};
  } catch (err) {
    throw new Error(`${lang}.json is not valid JSON: ${err.message}`);
  }
  if (!isPlainObject(json)) throw new Error(`${lang}.json must contain a JSON object`);
  return {
    json,
    text,
    contentType: res.ContentType || "application/json; charset=utf-8",
    cacheControl: res.CacheControl,
    etag: res.ETag,
  };
}

export async function listLanguages() {
  const config = getTranslationsConfig();
  const client = getClient(config);
  const langs = [];
  let token;
  do {
    const res = await client.send(
      new ListObjectsV2Command({ Bucket: config.bucket, Prefix: `${config.prefix}/`, ContinuationToken: token })
    );
    for (const obj of res.Contents || []) {
      const name = obj.Key.slice(config.prefix.length + 1);
      const m = name.match(/^([^/]+)\.json$/);
      if (m && isValidLang(m[1])) langs.push(m[1]);
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return langs.sort();
}

/** Loads every <lang>.json as flat string maps. */
export async function loadAll() {
  const config = getTranslationsConfig();
  const langs = await listLanguages();
  const files = await Promise.all(
    langs.map(async (lang) => {
      const raw = await readRaw(config, lang);
      return { lang, nested: isNested(raw.json), etag: raw.etag, strings: flattenStrings(raw.json) };
    })
  );
  return { sourceLang: config.sourceLang, prefix: config.prefix, bucket: config.bucket, files };
}

/**
 * Applies changes ({ [lang]: { [flatKey]: string } }) on top of the LATEST file contents,
 * so edits made elsewhere to other keys are kept. An empty string removes the key.
 * Languages in `createLangs` don't exist yet: their file is created, shaped like the
 * source file (nested or flat, same indentation and headers).
 */
export async function saveChanges(changes, createLangs = []) {
  const config = getTranslationsConfig();
  const known = new Set(await listLanguages());
  const creating = new Set();
  const results = [];

  for (const lang of createLangs) {
    if (!isValidNewLang(lang)) throw new Error(`Invalid language code: ${lang}`);
    if (known.has(lang)) throw new Error(`${lang}.json already exists`);
    creating.add(lang);
  }
  for (const [lang, patch] of Object.entries(changes)) {
    if (!isValidLang(lang) || !(known.has(lang) || creating.has(lang))) {
      throw new Error(`Unknown language file: ${lang}.json`);
    }
    if (!isPlainObject(patch)) throw new Error(`Changes for ${lang} must be an object`);
    for (const [k, v] of Object.entries(patch)) {
      if (typeof k !== "string" || !k.trim()) throw new Error(`Empty key in ${lang} changes`);
      if (typeof v !== "string") throw new Error(`Value for "${k}" in ${lang} must be a string`);
    }
  }

  let template = null;
  if (creating.size) {
    if (!known.has(config.sourceLang)) throw new Error(`Source file ${config.sourceLang}.json not found`);
    template = await readRaw(config, config.sourceLang);
  }

  const langs = [...new Set([...creating, ...Object.keys(changes)])];
  for (const lang of langs) {
    const patch = changes[lang] || {};
    const isNew = creating.has(lang);
    const raw = isNew
      ? { ...template, json: {}, nestedHint: isNested(template.json) }
      : await readRaw(config, lang);
    const nested = isNew ? raw.nestedHint : isNested(raw.json);
    let set = 0;
    let removed = 0;
    for (const [key, value] of Object.entries(patch)) {
      const path = pathFor(raw.json, nested, key);
      if (value === "") {
        deletePath(raw.json, path);
        removed++;
      } else {
        setPath(raw.json, path, value);
        set++;
      }
    }
    const indent = detectIndent(raw.text);
    const body = JSON.stringify(raw.json, null, indent) + (raw.text.endsWith("\n") ? "\n" : "");
    await getClient(config).send(
      new PutObjectCommand({
        Bucket: config.bucket,
        Key: objectKey(config, lang),
        Body: body,
        ContentType: raw.contentType,
        ...(raw.cacheControl ? { CacheControl: raw.cacheControl } : {}),
      })
    );
    results.push({ lang, created: isNew, set, removed });
  }
  return results;
}

/**
 * Deletes <prefix>/<lang>.json. A copy is kept first at <prefix>/_removed/<lang>-<timestamp>.json
 * (the editor ignores sub-folders) so a removal can be undone by hand.
 */
export async function removeLanguage(lang) {
  const config = getTranslationsConfig();
  if (!isValidLang(lang)) throw Object.assign(new Error("Invalid language code"), { status: 400 });
  if (lang === config.sourceLang) {
    throw Object.assign(new Error(`${lang}.json is the source language and can't be removed`), { status: 400 });
  }
  const known = new Set(await listLanguages());
  if (!known.has(lang)) throw Object.assign(new Error(`${lang}.json not found`), { status: 404 });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupKey = `${config.prefix}/${REMOVED_FOLDER}/${lang}-${stamp}.json`;
  const client = getClient(config);
  await client.send(
    new CopyObjectCommand({
      Bucket: config.bucket,
      CopySource: `${config.bucket}/${encodeURIComponent(objectKey(config, lang)).replace(/%2F/g, "/")}`,
      Key: backupKey,
    })
  );
  await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: objectKey(config, lang) }));
  return { lang, backupKey };
}
