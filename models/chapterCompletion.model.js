const mongoose = require("mongoose");

const chapterCompletionSchema = new mongoose.Schema({
  child: { type: mongoose.Schema.Types.ObjectId, ref: "Child", required: true },
  ownerId: { type: String, required: true, index: true },
  subject: { type: String, required: true, trim: true },
  syllabus: { type: String, required: true, trim: true },
  chapter: { type: String, required: true, trim: true },
  className: { type: String, required: true, trim: true },
  language: { type: String, default: "English" },
  questionCount: { type: Number, default: 10, min: 5, max: 20 },
  confidence: { type: String, enum: ["Easy", "Average", "Difficult", ""], default: "" },
  remarks: { type: String, default: "" },
  completedBy: { type: String, required: true },
  status: { type: String, enum: ["Generating", "Assessment Ready", "Generation Failed", "Assessment Attempted"], default: "Generating" },
  paper: { type: mongoose.Schema.Types.ObjectId, ref: "Paper", default: null },
  generationError: { type: String, default: "" },
  notificationRead: { type: Boolean, default: false },
  insights: {
    totalQuestions: { type: Number, default: 0 },
    attempted: { type: Number, default: 0 },
    correct: { type: Number, default: 0 },
    wrong: { type: Number, default: 0 },
    accuracy: { type: Number, default: 0 },
    nextAction: { type: String, default: "" },
    generatedAt: { type: Date, default: null },
  },
}, { timestamps: true });

// One initial assessment per child + subject + syllabus + chapter.
chapterCompletionSchema.index(
  { child: 1, subject: 1, syllabus: 1, chapter: 1 },
  { unique: true }
);

module.exports = mongoose.model("ChapterCompletion", chapterCompletionSchema);
