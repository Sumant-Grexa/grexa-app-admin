/**
 * Business Growth Agent (BGA) RAG source.
 * Password-login to get a JWT, then POST one rag-document per CDN file.
 * Flavor picks the server: prod → BGA_*, dev → BGA_DEV_* (no fallback, so dev never hits prod).
 */

import { docCodeForRelativePath } from "../docEntries.js";

const DEFAULT_BASE_URL = "https://services.grexa.ai";
const LOGIN_PATH = "/user-service/v1/auth/password-login";
const RAG_DOCUMENTS_PATH = "/bga-service-internal/v1/admin/rag-documents";
const TOOL_CODES = Object.freeze(["none"]);

async function readErrorDetails(response) {
  const text = await response.text().catch(() => response.statusText);
  return text || response.statusText;
}

/** Login response: { data: { authToken: { token, expiry }, user, orgs }, success }. Other spots kept as fallbacks. */
function extractJwt(payload) {
  const candidates = [
    payload?.data?.authToken?.token,
    payload?.authToken?.token,
    payload?.token,
    payload?.accessToken,
    payload?.access_token,
    payload?.jwt,
    payload?.data?.token,
    payload?.data?.accessToken,
    payload?.data?.access_token,
    payload?.data?.jwt,
  ];
  return candidates.find((value) => typeof value === "string" && value.length > 0) || null;
}

export const bgaSource = {
  id: "bga",
  label: "Business Growth Agent",

  getConfig(env = process.env, flavor = "prod") {
    const prefix = flavor === "dev" ? "BGA_DEV_" : "BGA_";
    const rawBaseUrl = env[`${prefix}API_BASE_URL`]?.trim() || (flavor === "dev" ? "" : DEFAULT_BASE_URL);
    return {
      envPrefix: prefix,
      baseUrl: rawBaseUrl ? rawBaseUrl.replace(/\/+$/, "") : null,
      email: env[`${prefix}ADMIN_EMAIL`] || null,
      password: env[`${prefix}ADMIN_PASSWORD`] || null,
    };
  },

  status(config) {
    const missing = [];
    if (!config.baseUrl) missing.push(`${config.envPrefix}API_BASE_URL`);
    if (!config.email) missing.push(`${config.envPrefix}ADMIN_EMAIL`);
    if (!config.password) missing.push(`${config.envPrefix}ADMIN_PASSWORD`);
    return missing.length
      ? { available: false, callsApi: true, note: `missing ${missing.join(", ")}` }
      : { available: true, callsApi: true, note: null };
  },

  async connect(config, log) {
    log("Logging in to Business Growth Agent...");
    const formData = new FormData();
    formData.append("email", config.email);
    formData.append("password", config.password);

    const response = await fetch(`${config.baseUrl}${LOGIN_PATH}`, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: formData,
    });
    if (!response.ok) {
      throw new Error(`BGA login failed (${response.status}): ${await readErrorDetails(response)}`);
    }
    log(`Login responded ${response.status}.`);

    const payload = await response.json().catch(() => null);
    const jwt = extractJwt(payload);
    if (!jwt) {
      const keys = payload && typeof payload === "object" ? Object.keys(payload).join(", ") : "none";
      throw new Error(`BGA login succeeded but no JWT found in response (top-level keys: ${keys}).`);
    }

    const expiry = payload?.data?.authToken?.expiry;
    log(`BGA login successful${expiry ? ` (token expires ${expiry})` : ""}.`);
    return { config, jwt };
  },

  async publish(ctx, doc, appVersion) {
    const body = {
      code: docCodeForRelativePath(doc.relativePath),
      appVersion,
      title: doc.title,
      sourceUrl: doc.fileUrl,
      toolCodes: [...TOOL_CODES],
      ...(doc.plan ? { plan: doc.plan } : {}),
      alwaysInclude: false,
      enabled: true,
    };

    const response = await fetch(`${ctx.config.baseUrl}${RAG_DOCUMENTS_PATH}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.jwt}`,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(
        `BGA create rag-document "${doc.relativePath}" failed (${response.status}): ${await readErrorDetails(response)}`
      );
    }

    const text = await response.text().catch(() => "");
    let responseBody = text;
    try {
      responseBody = text ? JSON.parse(text) : null;
    } catch {
      /* keep raw text */
    }
    return { status: response.status, request: body, response: responseBody };
  },
};
