/*
 * ─────────────────────────────────────────────────────────────────────────────
 *  Translator client — THE ONLY FILE THAT KNOWS WHICH TRANSLATION PROVIDER IS USED.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * To switch providers (Google Cloud Translate, DeepL, an LLM, …) rewrite this file
 * and keep its exports exactly as they are:
 *
 *   providerName: string                      shown in the UI
 *   limits: { batchSize, concurrency }        how the layer above should call us
 *   translateBatch(texts, { source, target }) → Promise<string[]>  (same length/order)
 *
 * `source`/`target` are the language codes from the bucket file names (e.g. "en",
 * "hi", "pt_BR"); map them to the provider's codes here. Placeholders like {count}
 * are already protected by translator.js, so this file just translates plain text.
 *
 * Current provider: the unofficial Google Translate web endpoint (no API key).
 * It is rate limited and can start refusing requests from one IP; errors surface
 * in the editor and the user can retry or type the translation.
 */

const ENDPOINT = "https://translate.googleapis.com/translate_a/single";
const TIMEOUT_MS = 15000;
const MAX_ATTEMPTS = 3;

export const providerName = "Google Translate (unofficial)";

export const limits = Object.freeze({ batchSize: 1, concurrency: 4 });

/** File code → Google code: "pt_BR" → "pt", "zh_TW" → "zh-TW", "he" → "iw". */
function toProviderCode(code) {
  const [base, region] = String(code).replace("_", "-").split("-");
  const lower = base.toLowerCase();
  if (lower === "zh") return region && /^(tw|hk|hant)$/i.test(region) ? "zh-TW" : "zh-CN";
  if (lower === "he") return "iw";
  return lower;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function translateOne(text, source, target) {
  const params = new URLSearchParams({ client: "gtx", sl: source, tl: target, dt: "t", q: text });
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`${ENDPOINT}?${params}`, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.text();
      if (res.status === 429 || body.startsWith("<")) {
        throw Object.assign(new Error("Google Translate is rate limiting requests. Try again in a minute."), {
          retryable: true,
        });
      }
      if (!res.ok) throw new Error(`Google Translate returned HTTP ${res.status}`);
      const data = JSON.parse(body);
      // data[0] = [[translatedSegment, originalSegment, …], …]
      if (!Array.isArray(data?.[0])) throw new Error("Unexpected response from Google Translate");
      return data[0].map((seg) => (Array.isArray(seg) ? seg[0] || "" : "")).join("");
    } catch (err) {
      lastErr = err;
      const retryable = err.retryable || err.name === "TimeoutError" || err.name === "TypeError";
      if (!retryable || attempt === MAX_ATTEMPTS) break;
      await sleep(600 * attempt);
    }
  }
  throw lastErr;
}

export async function translateBatch(texts, { source, target }) {
  const sl = toProviderCode(source);
  const tl = toProviderCode(target);
  const out = [];
  for (const text of texts) out.push(await translateOne(text, sl, tl));
  return out;
}
