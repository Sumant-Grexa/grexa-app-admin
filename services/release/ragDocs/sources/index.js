import { beaconSource } from "./beacon.js";
import { bgaSource } from "./bga.js";

/**
 * Registered RAG doc sources. To add a source: create a module implementing
 * { id, label, getConfig(env), status(config), connect(config, log), publish(ctx, doc, appVersion) }
 * and add it here. To remove one, delete it from this list. The UI picks this up via GET /rag-sources.
 */
export const RAG_SOURCES = Object.freeze([beaconSource, bgaSource]);

export function getRagSource(id) {
  return RAG_SOURCES.find((source) => source.id === id) || null;
}
