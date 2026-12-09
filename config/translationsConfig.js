/**
 * Config for the translations editor: <prefix>/<lang>.json in the CDN bucket.
 * Uses the same R2/S3 bucket and credentials as the rest of the app.
 */
const PREFIX = "app_localizations";
const SOURCE_LANG = "en";

export function getTranslationsConfig() {
  const bucket = process.env.R2_BUCKET_NAME || null;
  const endpoint = process.env.R2_S3_ENDPOINT || null;
  const accessKeyId = process.env.R2_S3_ACCESS_KEY_ID || null;
  const secretAccessKey = process.env.R2_S3_SECRET_ACCESS_KEY || null;
  const sessionToken = process.env.R2_S3_SESSION_TOKEN || null;

  const missing = [];
  if (!bucket) missing.push("R2_BUCKET_NAME");
  if (!endpoint) missing.push("R2_S3_ENDPOINT");
  if (!accessKeyId) missing.push("R2_S3_ACCESS_KEY_ID");
  if (!secretAccessKey) missing.push("R2_S3_SECRET_ACCESS_KEY");
  if (missing.length) {
    throw new Error(`Translations bucket config is incomplete. Missing: ${missing.join(", ")}`);
  }

  return Object.freeze({
    bucket,
    endpoint,
    accessKeyId,
    secretAccessKey,
    sessionToken,
    prefix: PREFIX,
    sourceLang: SOURCE_LANG,
  });
}
