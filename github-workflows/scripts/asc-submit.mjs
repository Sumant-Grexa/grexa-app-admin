#!/usr/bin/env node
// App Store Connect submission script.
// Called by release-ios.yml after the IPA is uploaded via Transporter.
// All config comes from env vars — no file system secrets.

import { createSign } from "crypto";

const {
  ASC_KEY_ID,
  ASC_ISSUER_ID,
  ASC_PRIVATE_KEY,   // raw PEM contents (not a path)
  ASC_APP_ID,
  VERSION_STRING,
  RELEASE_NOTES = "",
  ROLLOUT_TYPE = "full",  // 'full' | 'phased' | 'manual'
} = process.env;

for (const [name, val] of Object.entries({ ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_APP_ID, VERSION_STRING })) {
  if (!val) throw new Error(`Missing env var: ${name}`);
}

const ASC_PRIVATE_KEY_NORMALIZED = ASC_PRIVATE_KEY.replace(/\\n/g, "\n").trim();
if (!ASC_PRIVATE_KEY_NORMALIZED.includes("BEGIN PRIVATE KEY")) {
  throw new Error("ASC_PRIVATE_KEY does not look like a valid .p8 private key.");
}

const BASE = "https://api.appstoreconnect.apple.com/v1";

const ALLOWED_ATTRIBUTES = {
  appStoreVersions: new Set(["platform", "versionString", "releaseType"]),
  appStoreVersionLocalizations: new Set([
    "locale",
    "description",
    "keywords",
    "marketingUrl",
    "promotionalText",
    "supportUrl",
    "whatsNew",
  ]),
  appStoreVersionPhasedReleases: new Set(["phasedReleaseState"]),
};

const ATTRIBUTE_ALIASES = {
  appStoreVersionLocalizations: {
    // Common mistake; ASC expects `whatsNew`.
    whatsNewText: "whatsNew",
  },
};

function normalizeAttributes(resourceType, attributes = {}) {
  const aliases = ATTRIBUTE_ALIASES[resourceType] ?? {};
  const allowed = ALLOWED_ATTRIBUTES[resourceType];
  if (!allowed) return attributes;

  const normalized = {};
  const unknown = [];

  for (const [key, value] of Object.entries(attributes)) {
    const mapped = aliases[key] ?? key;
    if (!allowed.has(mapped)) {
      unknown.push(key);
      continue;
    }
    normalized[mapped] = value;
  }

  if (unknown.length) {
    throw new Error(
      `Invalid attributes for ${resourceType}: ${unknown.join(", ")}. Allowed keys: ${Array.from(allowed).join(", ")}`
    );
  }

  return normalized;
}

function validateRolloutType(value) {
  if (!["full", "phased", "manual"].includes(value)) {
    throw new Error(`Invalid ROLLOUT_TYPE: ${value}. Expected one of: full, phased, manual`);
  }
}

// ── JWT (ES256, no external deps) ────────────────────────────────────────────
function generateToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: ASC_KEY_ID, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iss: ASC_ISSUER_ID, iat: now, exp: now + 1200, aud: "appstoreconnect-v1" })).toString("base64url");
  const data = `${header}.${payload}`;
  const sign = createSign("SHA256");
  sign.update(data);
  // JWT ES256 expects JOSE signature format (raw r||s / IEEE-P1363), not DER.
  const sig = sign.sign({ key: ASC_PRIVATE_KEY_NORMALIZED, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${data}.${sig}`;
}

// ── API fetch ─────────────────────────────────────────────────────────────────
async function asc(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${generateToken()}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`ASC ${method} ${path} → ${res.status}: ${JSON.stringify(err.errors ?? err)}`);
  }
  return res.status === 204 ? null : res.json();
}

// ── Poll for valid build ──────────────────────────────────────────────────────
async function pollForValidBuild(maxAttempts = 40, intervalMs = 60_000) {
  for (let i = 1; i <= maxAttempts; i++) {
    const data = await asc("GET", `/builds?filter[app]=${ASC_APP_ID}&filter[processingState]=VALID&sort=-uploadedDate&limit=1`);
    const buildId = data.data?.[0]?.id;
    if (buildId) return buildId;
    console.log(`  [${i}/${maxAttempts}] Build still processing, retrying in ${intervalMs / 1000}s…`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("Build did not become VALID within the allowed time.");
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  validateRolloutType(ROLLOUT_TYPE);

  // releaseType mapping
  const releaseType = ROLLOUT_TYPE === "manual" ? "MANUAL" : "AFTER_APPROVAL";

  // 1. Poll for valid build
  console.log("Waiting for build to be processed by Apple…");
  const buildId = await pollForValidBuild();
  console.log(`Build ready: ${buildId}`);

  // 2. Create App Store version
  const versionAttributes = normalizeAttributes("appStoreVersions", {
    platform: "IOS",
    versionString: VERSION_STRING,
    releaseType,
  });

  const versionRes = await asc("POST", "/appStoreVersions", {
    data: {
      type: "appStoreVersions",
      attributes: versionAttributes,
      relationships: { app: { data: { type: "apps", id: ASC_APP_ID } } },
    },
  });
  const versionId = versionRes.data.id;
  console.log(`App Store version created: ${versionId}`);

  // 3. Release notes
  if (RELEASE_NOTES) {
    const locale = "en-US";
    const locs = await asc("GET", `/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`);
    const existingLoc = locs.data?.find((l) => l.attributes?.locale === locale);

    if (existingLoc) {
      const attrs = normalizeAttributes("appStoreVersionLocalizations", { whatsNew: RELEASE_NOTES });
      await asc("PATCH", `/appStoreVersionLocalizations/${existingLoc.id}`, {
        data: { type: "appStoreVersionLocalizations", id: existingLoc.id, attributes: attrs },
      });
    } else {
      const attrs = normalizeAttributes("appStoreVersionLocalizations", { locale, whatsNew: RELEASE_NOTES });
      await asc("POST", "/appStoreVersionLocalizations", {
        data: {
          type: "appStoreVersionLocalizations",
          attributes: attrs,
          relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: versionId } } },
        },
      });
    }
    console.log("Release notes set.");
  }

  // 4. Link build to version
  await asc("PATCH", `/appStoreVersions/${versionId}`, {
    data: {
      type: "appStoreVersions",
      id: versionId,
      relationships: { build: { data: { type: "builds", id: buildId } } },
    },
  });
  console.log("Build linked to version.");

  // 5. Phased release (only for 'phased')
  if (ROLLOUT_TYPE === "phased") {
    const phasedAttributes = normalizeAttributes("appStoreVersionPhasedReleases", {
      phasedReleaseState: "ACTIVE",
    });

    await asc("POST", "/appStoreVersionPhasedReleases", {
      data: {
        type: "appStoreVersionPhasedReleases",
        attributes: phasedAttributes,
        relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: versionId } } },
      },
    });
    console.log("Phased release configured (7-day rollout).");
  }

  // 6. Submit for review
  await asc("POST", "/appStoreVersionSubmissions", {
    data: {
      type: "appStoreVersionSubmissions",
      relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: versionId } } },
    },
  });
  console.log("Submitted for App Store review.");
}

main().catch((err) => { console.error(err.message); process.exit(1); });
