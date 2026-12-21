const express = require("express");
const { auth } = require("../middleware/auth");
const { createChapterCompletion, getChapterCompletions, retryChapterAssessment } = require("../controllers/chapterCompletion.controller");
const router = express.Router();
router.get("/", auth, getChapterCompletions);
router.post("/", auth, createChapterCompletion);
router.post("/:id/retry", auth, retryChapterAssessment);
module.exports = router;
