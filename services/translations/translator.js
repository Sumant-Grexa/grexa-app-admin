import * as client from "./translatorClient.js";

/*
 * Provider-agnostic translation layer. The app only ever calls this module;
 * the provider lives in translatorClient.js (swap that one file to change it).
 *
 * Handles what every provider needs: skipping blanks, protecting placeholders
 * such as {count} / %s / %1$d so they come back intact, chunking and concurrency.
 */

const PLACEHOLDER_RE = /\{[^{}\s]+\}|%(?:\d+\$)?[sdif@]/g;

/** "{count} new" → { text: "{0} new", tokens: ["{count}"] } */
function protect(text) {
  const tokens = [];
  const masked = text.replace(PLACEHOLDER_RE, (m) => `{${tokens.push(m) - 1}}`);
  return { text: masked, tokens };
}

/** Any Unicode decimal digit → its value (Devanagari "३" → 3, full-width "３" → 3). */
function digitValue(ch) {
  const cp = ch.codePointAt(0);
  // Decimal digits sit in runs of ten starting at zero: walk back to the run's start.
  for (let zero = cp; zero > cp - 10; zero--) {
    if (!/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) return cp - zero;
  }
  return 0;
}

function restore(text, tokens) {
  if (!tokens.length) return text;
  // Providers sometimes add spaces, full-width braces or local digits: "{ ३ }", "｛0｝".
  return text.replace(/[{｛]\s*(\p{Nd}+)\s*[}｝]/gu, (m, digits) => {
    const idx = Number([...digits].map(digitValue).join(""));
    return tokens[idx] ?? m;
  });
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export const providerName = client.providerName;

/**
 * Translates `texts` from `source` into each language in `targets`.
 * Returns { translations: { [lang]: (string|null)[] }, errors: { [lang]: string } }.
 * A language that fails gets nulls and an error message; others still succeed.
 */
export async function translate({ texts, source, targets }) {
  const prepared = texts.map((t) => protect(String(t ?? "")));
  const batchSize = Math.max(1, client.limits.batchSize || 1);

  const jobs = [];
  for (const target of targets) {
    const indexes = prepared.map((p, i) => (p.text.trim() ? i : -1)).filter((i) => i >= 0);
    for (let i = 0; i < indexes.length; i += batchSize) jobs.push({ target, indexes: indexes.slice(i, i + batchSize) });
  }

  const translations = Object.fromEntries(
    targets.map((t) => [t, prepared.map((p) => (p.text.trim() ? null : p.text))])
  );
  const errors = {};

  await mapLimit(jobs, client.limits.concurrency || 1, async ({ target, indexes }) => {
    if (errors[target]) return;
    try {
      const result = await client.translateBatch(
        indexes.map((i) => prepared[i].text),
        { source, target }
      );
      indexes.forEach((i, j) => {
        translations[target][i] = restore(String(result[j] ?? ""), prepared[i].tokens);
      });
    } catch (err) {
      errors[target] = err.message || "Translation failed";
    }
  });

  return { translations, errors };
}
