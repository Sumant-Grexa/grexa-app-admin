const SUPPORT_AGENT_RAG_RELATIVE_PATH = "docs/support-agent-rag";

function loadConfig() {
  const githubToken = process.env.GITHUB_TOKEN;
  const githubRepo = process.env.GITHUB_REPO;
  const googleChatWebhookUrl = process.env.GOOGLE_CHAT_WEBHOOK_URL || null;
  const googleChatReleaseNotifyEnabled =
    process.env.GOOGLE_CHAT_RELEASE_NOTIFY_ENABLED?.trim().toLowerCase() !== "false";
  const googleChatRagDocsWebhookUrl =
    process.env.GOOGLE_CHAT_RAG_DOCS_WEBHOOK_URL || process.env.GOOGLE_CHAT_BEACON_DOCS_WEBHOOK_URL || null;
  const flutterAppRepoPath = process.env.FLUTTER_APP_REPO_PATH || null;

  if (!githubToken) throw new Error("Missing env var: GITHUB_TOKEN");
  if (!githubRepo) throw new Error("Missing env var: GITHUB_REPO");

  // Shared RAG docs settings (docs dir + CDN). Per-source settings live in services/release/ragDocs/sources/*.
  // Missing values are reported when a sync actually runs, so a partial setup never blocks app releases.
  const ragDocs = Object.freeze({
    localDocsDir: flutterAppRepoPath
      ? `${flutterAppRepoPath.replace(/\/+$/, "")}/${SUPPORT_AGENT_RAG_RELATIVE_PATH}`
      : null,
    r2: Object.freeze({
      bucketName: process.env.R2_BUCKET_NAME || null,
      endpoint: process.env.R2_S3_ENDPOINT || null,
      accessKeyId: process.env.R2_S3_ACCESS_KEY_ID || null,
      secretAccessKey: process.env.R2_S3_SECRET_ACCESS_KEY || null,
      sessionToken: process.env.R2_S3_SESSION_TOKEN || null,
      publicBaseUrl: process.env.R2_PUBLIC_BASE_URL || null,
    }),
  });

  return Object.freeze({
    githubToken,
    githubRepo,
    googleChatWebhookUrl,
    googleChatReleaseNotifyEnabled,
    googleChatRagDocsWebhookUrl,
    flutterAppRepoPath,
    ragDocs,
  });
}

let _config = null;

export function getReleaseConfig() {
  if (!_config) _config = loadConfig();
  return _config;
}

/**
 * Prod web deploy target. Validated lazily, only when the web platform is selected.
 * @returns {{ repoPath: string, buildOutput: string, flavor: string, remote: { host: string, user: string, path: string } }}
 */
export function getWebProdConfig() {
  const repoPath = process.env.FLUTTER_APP_REPO_PATH;
  const remotePath = process.env.WEB_PROD_REMOTE_PATH;
  const missing = [];
  if (!repoPath) missing.push("FLUTTER_APP_REPO_PATH");
  if (!remotePath) missing.push("WEB_PROD_REMOTE_PATH");
  if (missing.length) throw new Error(`Missing env var(s): ${missing.join(", ")}`);

  return {
    repoPath,
    buildOutput: `${repoPath.replace(/\/+$/, "")}/build/web`,
    flavor: process.env.WEB_PROD_FLAVOR || "prod",
    remote: {
      host: process.env.WEB_PROD_HOST || "10.160.0.110",
      user: process.env.WEB_PROD_USER || "sumant",
      path: remotePath.replace(/\/+$/, ""),
    },
  };
}
