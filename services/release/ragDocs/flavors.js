/**
 * RAG docs flavors.
 * - prod: docs from master, CDN under support-agent-rag/, published to the prod sources.
 * - dev:  docs from any branch, CDN under support-agent-rag-dev/, published to the dev sources.
 */
export const PROD_BRANCH = "master";

export const RAG_FLAVORS = Object.freeze({
  prod: Object.freeze({ id: "prod", bucketPrefix: "support-agent-rag", fixedBranch: PROD_BRANCH }),
  dev: Object.freeze({ id: "dev", bucketPrefix: "support-agent-rag-dev", fixedBranch: null }),
});

export function getRagFlavor(flavor) {
  const found = RAG_FLAVORS[String(flavor || "prod").trim().toLowerCase()];
  if (!found) throw new Error(`Unknown RAG docs flavor "${flavor}" (expected dev or prod)`);
  return found;
}

/** Prod always uses master; dev requires an explicit branch. */
export function resolveRagBranch(flavor, branch) {
  const { fixedBranch, id } = getRagFlavor(flavor);
  if (fixedBranch) return fixedBranch;
  const value = String(branch || "").trim();
  if (!value) throw new Error(`A branch is required for the ${id} flavor`);
  return value;
}
