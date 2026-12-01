/**
 * Beacon (Chatwoot captain) RAG source.
 * Signs in with devise-token-auth and creates one captain document per CDN file.
 */

/** Flip to true to actually call the Beacon API. While false, Beacon only gets the CDN upload. */
export const BEACON_API_CALL_ENABLED_IN_CODE = false;

const SIGN_IN_PATH = "/auth/sign_in";

function parseAccountIdFromBaseUrl(urlValue) {
  if (!urlValue) return null;
  try {
    const match = new URL(urlValue).pathname.match(/\/api\/v1\/accounts\/([^/]+)/i);
    return match?.[1] || null;
  } catch {
    return null;
  }
}

async function readErrorDetails(response) {
  const text = await response.text().catch(() => response.statusText);
  return text || response.statusText;
}

function rotateAuthHeaders(authHeaders, response) {
  const accessToken = response.headers.get("access-token");
  const client = response.headers.get("client");
  const uid = response.headers.get("uid");
  if (accessToken) authHeaders.accessToken = accessToken;
  if (client) authHeaders.client = client;
  if (uid) authHeaders.uid = uid;
}

export const beaconSource = {
  id: "beacon",
  label: "Beacon",

  getConfig(env = process.env, flavor = "prod") {
    const baseUrl = env.BEACON_API_BASE_URL?.trim() || null;
    return {
      flavor,
      apiCallEnabled: BEACON_API_CALL_ENABLED_IN_CODE,
      baseUrl,
      accountId: env.BEACON_ACCOUNT_ID || parseAccountIdFromBaseUrl(baseUrl),
      assistantId: env.BEACON_ASSISTANT_ID || null,
      adminEmail: env.BEACON_ADMIN_EMAIL || null,
      adminPassword: env.BEACON_ADMIN_PASSWORD || null,
    };
  },

  status(config) {
    // Beacon has no dev server; never publish dev docs to it.
    if (config.flavor === "dev") {
      return { available: false, callsApi: true, note: "prod only" };
    }
    if (!config.apiCallEnabled) {
      return { available: true, callsApi: false, note: "API off in code (CDN only)" };
    }
    const missing = [];
    if (!config.baseUrl) missing.push("BEACON_API_BASE_URL");
    if (!config.accountId) missing.push("BEACON_ACCOUNT_ID");
    if (!config.assistantId) missing.push("BEACON_ASSISTANT_ID");
    if (!config.adminEmail) missing.push("BEACON_ADMIN_EMAIL");
    if (!config.adminPassword) missing.push("BEACON_ADMIN_PASSWORD");
    return missing.length
      ? { available: false, callsApi: true, note: `missing ${missing.join(", ")}` }
      : { available: true, callsApi: true, note: null };
  },

  async connect(config, log) {
    const origin = new URL(config.baseUrl).origin;
    const url = new URL(SIGN_IN_PATH, origin).toString();
    log("Signing in to Beacon...");

    const response = await fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    });

    if (response.status === 206) {
      throw new Error("Beacon sign-in requires MFA (206). MFA flow is not automated yet.");
    }
    if (!response.ok) {
      throw new Error(`Beacon sign-in failed (${response.status}): ${await readErrorDetails(response)}`);
    }

    const authHeaders = {
      accessToken: response.headers.get("access-token"),
      client: response.headers.get("client"),
      uid: response.headers.get("uid"),
    };
    if (!authHeaders.accessToken || !authHeaders.client || !authHeaders.uid) {
      throw new Error("Beacon sign-in succeeded but auth headers are missing (access-token/client/uid).");
    }

    log("Beacon sign-in successful.");
    return {
      config,
      authHeaders,
      documentsUrl: new URL(
        `/api/v1/accounts/${encodeURIComponent(String(config.accountId))}/captain/documents`,
        origin
      ).toString(),
    };
  },

  async publish(ctx, doc) {
    const formData = new FormData();
    formData.append("document[assistant_id]", String(ctx.config.assistantId));
    formData.append("document[external_link]", doc.fileUrl);
    formData.append("document[name]", doc.title);

    const response = await fetch(ctx.documentsUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "access-token": ctx.authHeaders.accessToken,
        client: ctx.authHeaders.client,
        uid: ctx.authHeaders.uid,
      },
      body: formData,
    });

    if (!response.ok) {
      throw new Error(
        `Beacon create document "${doc.relativePath}" failed (${response.status}): ${await readErrorDetails(response)}`
      );
    }
    rotateAuthHeaders(ctx.authHeaders, response);
  },
};
