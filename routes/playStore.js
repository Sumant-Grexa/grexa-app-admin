import { Router } from "express";
import requireAuth from "../middleware/auth.js";
import {
  startRelease,
  getReleaseStatus,
  getReleaseLog,
  getRagSources,
  getRagBranches,
  testRagDocsSync,
  triggerRagDocsSync,
  getRagSyncStatus,
} from "../controllers/playStoreController.js";

const router = Router();

router.post("/play-store/release", requireAuth, startRelease);
router.get("/play-store/status", requireAuth, getReleaseStatus);
router.get("/play-store/log", requireAuth, getReleaseLog);
router.get("/play-store/rag-sources", requireAuth, getRagSources);
router.get("/play-store/rag-branches", requireAuth, getRagBranches);
router.post("/play-store/test-rag-docs-sync", requireAuth, testRagDocsSync);
router.post("/play-store/rag-docs-sync", requireAuth, triggerRagDocsSync);
router.get("/play-store/rag-docs-sync/status", requireAuth, getRagSyncStatus);

export default router;
