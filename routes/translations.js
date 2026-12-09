import { Router } from "express";
import { deleteLanguage, getTranslations, saveTranslations, translateTexts } from "../controllers/translationsController.js";

const router = Router();

router.get("/translations", getTranslations);
router.post("/translations/save", saveTranslations);
router.post("/translations/translate", translateTexts);
router.delete("/translations/languages/:lang", deleteLanguage);

export default router;
