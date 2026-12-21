const mongoose = require("mongoose");
const ChapterCompletion = require("../models/chapterCompletion.model");
const Children = require("../models/child.model");
const Paper = require("../models/paper.model");
const { getGenerateQuestion } = require("../utils/question.ai");

const clean = (value) => String(value || "").trim();

exports.createChapterCompletion = async (req, res) => {
  try {
    const { childId, subject, syllabus, chapter, language = "English", questionCount = 10, confidence = "", remarks = "" } = req.body;
    if (![childId, subject, syllabus, chapter].every((v) => clean(v))) {
      return res.status(400).json({ success: false, message: "Child, subject, syllabus and chapter are required." });
    }
    if (!mongoose.Types.ObjectId.isValid(childId)) {
      return res.status(400).json({ success: false, message: "Invalid student selection." });
    }
    const count = Number(questionCount);
    if (![5, 10, 15, 20].includes(count)) {
      return res.status(400).json({ success: false, message: "Question count must be 5, 10, 15 or 20." });
    }

    const role = req.user.role;
    if (!["parent", "admin"].includes(role)) {
      return res.status(403).json({ success: false, message: "Chapter completion entry is currently enabled for parent and admin accounts. Teacher/student account mapping is not configured in this backend." });
    }
    const childFilter = { _id: childId, isDeleted: { $ne: true } };
    if (role !== "admin") childFilter.parent = String(req.user.id);
    const child = await Children.findOne(childFilter);
    if (!child) return res.status(404).json({ success: false, message: "Student not found or you do not have access to this student." });

    const identity = {
      child: child._id,
      subject: clean(subject),
      syllabus: clean(syllabus),
      chapter: clean(chapter),
    };
    let completion;
    try {
      completion = await ChapterCompletion.create({
        ...identity,
        ownerId: String(req.user.id),
        className: clean(child.grade),
        language: clean(language) || "English",
        questionCount: count,
        confidence,
        remarks: clean(remarks),
        completedBy: role,
        status: "Generating",
      });
    } catch (error) {
      if (error.code === 11000) {
        const existing = await ChapterCompletion.findOne(identity).populate("paper", "_id subject chapter_from className").populate("child", "name grade");
        return res.status(200).json({ success: true, duplicate: true, message: "An initial assessment already exists for this chapter.", data: existing });
      }
      throw error;
    }

    try {
      const questions = await getGenerateQuestion({
        className: child.grade,
        subject: identity.subject,
        syllabus: identity.syllabus,
        chapter_from: identity.chapter,
        language: completion.language,
        no_of_question: String(count),
      });
      if (!Array.isArray(questions) || questions.length === 0) throw new Error("Question generator returned no questions.");

      const paperPayload = {
        className: child.grade,
        subject: identity.subject,
        syllabus: identity.syllabus,
        chapter_from: identity.chapter,
        language: completion.language,
        authorId: String(req.user.id),
        questions,
        otp: Math.floor(10000 + Math.random() * 90000),
        no_of_question: String(count),
        children: child._id,
        childrenId: String(child._id),
        learningCycleCompletionId: completion._id,
        paperStatus: "Pending",
      };
      if (mongoose.Types.ObjectId.isValid(req.user.id)) paperPayload.author = req.user.id;
      const paper = await Paper.create(paperPayload);
      completion.paper = paper._id;
      completion.status = "Assessment Ready";
      completion.generationError = "";
      await completion.save();
      const result = await ChapterCompletion.findById(completion._id).populate("child", "name grade").populate("paper", "_id subject chapter_from className questions createdAt");
      return res.status(201).json({ success: true, message: "Chapter marked complete and assessment generated.", data: result });
    } catch (generationError) {
      completion.status = "Generation Failed";
      completion.generationError = generationError.message || "Assessment generation failed.";
      await completion.save();
      return res.status(502).json({ success: false, message: "Chapter completion was saved, but assessment generation failed. Please retry from the Learning Cycle page.", data: { completionId: completion._id, status: completion.status } });
    }
  } catch (error) {
    console.error("Chapter completion error:", error);
    return res.status(500).json({ success: false, message: "Unable to save chapter completion." });
  }
};

exports.getChapterCompletions = async (req, res) => {
  try {
    const filter = {};
    if (req.user.role === "parent") filter.ownerId = String(req.user.id);
    const rows = await ChapterCompletion.find(filter)
      .populate("child", "name grade")
      .populate("paper", "_id subject chapter_from className questions answers createdAt")
      .sort({ createdAt: -1 }).limit(200).lean();
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error("Get chapter completions error:", error);
    return res.status(500).json({ success: false, message: "Unable to load learning cycle records." });
  }
};

exports.retryChapterAssessment = async (req, res) => {
  try {
    const row = await ChapterCompletion.findById(req.params.id).populate("child");
    if (!row) return res.status(404).json({ success: false, message: "Chapter completion not found." });
    if (req.user.role !== "admin" && row.ownerId !== String(req.user.id)) return res.status(403).json({ success: false, message: "Not authorized." });
    if (row.status === "Assessment Ready" && row.paper) return res.status(200).json({ success: true, message: "Assessment already exists.", data: row });
    if (row.status !== "Generation Failed") return res.status(409).json({ success: false, message: "This assessment cannot be retried in its current status." });
    row.status = "Generating"; row.generationError = ""; await row.save();
    try {
      const questions = await getGenerateQuestion({ className: row.child.grade, subject: row.subject, syllabus: row.syllabus, chapter_from: row.chapter, language: row.language, no_of_question: String(row.questionCount) });
      if (!Array.isArray(questions) || !questions.length) throw new Error("Question generator returned no questions.");
      const payload = { className: row.child.grade, subject: row.subject, syllabus: row.syllabus, chapter_from: row.chapter, language: row.language, authorId: row.ownerId, questions, otp: Math.floor(10000 + Math.random() * 90000), no_of_question: String(row.questionCount), children: row.child._id, childrenId: String(row.child._id), learningCycleCompletionId: row._id, paperStatus: "Pending" };
      if (mongoose.Types.ObjectId.isValid(row.ownerId)) payload.author = row.ownerId;
      const paper = await Paper.create(payload);
      row.paper = paper._id; row.status = "Assessment Ready"; await row.save();
      return res.status(201).json({ success: true, message: "Assessment generated.", data: row });
    } catch (e) {
      row.status = "Generation Failed"; row.generationError = e.message || "Generation failed"; await row.save();
      return res.status(502).json({ success: false, message: "Assessment generation failed again. Please try later." });
    }
  } catch (error) {
    console.error("Retry chapter assessment error:", error);
    return res.status(500).json({ success: false, message: "Unable to retry assessment generation." });
  }
};
