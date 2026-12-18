const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { getGenerateQuestion } = require("../utils/question.ai");
const LearningVerification = require("../models/learningVerification.model");
const {
    generateQuestionExplanation: generateLearningResourcesAI,
} = require("../utils/question.ai");

const Paper = require("../models/paper.model");
const User = require("../models/user.model");
const Children = require("../models/child.model");

// NEW MODEL

const {
    successResponse,
    errorResponse,
    customErrorResponse,
} = require("../utils/response.dto");


const { generateOTP } = require("../utils/generate.otp");

//=====================================================
// Learning Resource Constants
//=====================================================

const LEARNING_RESOURCE_PENDING_MESSAGE =
    "Learning resources are being prepared. Please try again in a few moments.";


//const {searchLearningResources,} = require("../utils/searchResources");
const generateLearningResourcesSequentially = async (
    paperData,
    questionNumbers = []
) => {
    const requestId = `LR-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const startTime = Date.now();
    const paper = paperData?.toObject ? paperData.toObject() : paperData;

    console.log("LEARNING RESOURCE GENERATION STARTED", {
        requestId,
        paperId: paper?._id?.toString(),
        requestedQuestions: questionNumbers
    });

    if (!paper || !Array.isArray(paper.questions)) {
        console.error("Invalid paper received.", requestId);
        return;
    }

    const uniqueQuestionNumbers = [
        ...new Set(questionNumbers.map(Number).filter(Number.isFinite))
    ];

    // Track only question numbers that still need a saved learning resource.
    let pending = [];
    for (const questionNumber of uniqueQuestionNumbers) {
        const originalQuestion = paper.questions.find(
            q => Number(q.questionNumber) === questionNumber
        );
        if (!originalQuestion) {
            console.warn(`Question ${questionNumber} not found in paper.`);
            continue;
        }

        const exists = await LearningVerification.findOne({
            paper: paper._id,
            questionIndex: questionNumber
        }).select("_id");

        if (!exists) pending.push({ questionNumber, originalQuestion });
    }

    let totalSaved = 0;
    let totalFailed = 0;
    let callNumber = 0;
    const maxCalls = pending.length; // Every successful round must save at least one item.

    while (pending.length > 0 && callNumber < maxCalls) {
        callNumber++;
        const currentBatch = pending.slice();
        const batchNumbers = new Set(currentBatch.map(q => q.questionNumber));

        console.log(`[${requestId}] AI batch ${callNumber}:`, {
            pendingCount: currentBatch.length,
            questionNumbers: [...batchNumbers]
        });

        let aiResponse;
        try {
            aiResponse = await generateLearningResourcesAI({
                className: paper.className || paper.class,
                subject: paper.subject,
                syllabus: paper.syllabus,
                chapter_from: paper.chapter_from,
                language: paper.language,
                questions: currentBatch.map(item => item.originalQuestion)
            });
        } catch (error) {
            console.error(`[${requestId}] AI batch ${callNumber} failed:`, error.message);
            // Stop this run safely. Already-saved explanations remain in MongoDB.
            totalFailed += pending.length;
            break;
        }

        if (!aiResponse || !Array.isArray(aiResponse.questions)) {
            console.error(`[${requestId}] AI batch ${callNumber} returned no questions array.`);
            totalFailed += pending.length;
            break;
        }

        // Keep only valid responses for questions actually requested in this batch.
        const responseMap = new Map();
        for (const item of aiResponse.questions) {
            const number = Number(item?.questionNumber);
            const valid =
                Number.isFinite(number) &&
                batchNumbers.has(number) &&
                typeof item.topic === "string" && item.topic.trim() &&
                typeof item.learningObjective === "string" && item.learningObjective.trim() &&
                Array.isArray(item.keywords) &&
                typeof item.explanation === "string" && item.explanation.trim();

            if (valid && !responseMap.has(number)) responseMap.set(number, item);
        }

        let savedThisCall = 0;

        // Save each valid explanation immediately; do not wait for the whole batch.
        for (const pendingItem of currentBatch) {
            const { questionNumber, originalQuestion } = pendingItem;
            const aiItem = responseMap.get(questionNumber);
            if (!aiItem) continue;

            try {
                // Recheck to avoid duplicates if another worker saved it meanwhile.
                const existing = await LearningVerification.findOne({
                    paper: paper._id,
                    questionIndex: questionNumber
                }).select("_id");

                if (!existing) {
                    await LearningVerification.create({
                        paper: paper._id,
                        questionIndex: questionNumber,
                        originalQuestion,
                        topic: aiItem.topic.trim(),
                        learningObjective: aiItem.learningObjective.trim(),
                        keywords: aiItem.keywords,
                        explanation: aiItem.explanation.trim(),
                        videos: [],
                        pdfs: [],
                        videoSearchQuery: typeof aiItem.videoSearchQuery === "string"
                            ? aiItem.videoSearchQuery : "",
                        pdfSearchQuery: typeof aiItem.pdfSearchQuery === "string"
                            ? aiItem.pdfSearchQuery : "",
                        questions: [],
                        totalQuestions: 0,
                        score: 0,
                        scorePercentage: 0,
                        status: "Pending",
                        attempts: 0,
                        createdBy: paper.author || paper.authorId
                    });
                    savedThisCall++;
                }

            } catch (error) {
                // Duplicate-key races are treated as already completed.
                if (error.code === 11000) {
                    } else {
                    console.error(
                        `[${requestId}] Save failed for question ${questionNumber}:`,
                        error.message
                    );
                }
            }
        }

        totalSaved += savedThisCall;

        // Refresh pending state from DB. This ensures only genuinely missing records
        // are sent in the next API call, including records saved by another worker.
        const stillPending = [];
        for (const item of currentBatch) {
            const exists = await LearningVerification.findOne({
                paper: paper._id,
                questionIndex: item.questionNumber
            }).select("_id");
            if (!exists) stillPending.push(item);
        }

        console.log(`[${requestId}] Batch ${callNumber} saved ${savedThisCall}; remaining ${stillPending.length}.`);

        // No progress means another identical request is unlikely to help.
        if (stillPending.length >= currentBatch.length) {
            totalFailed += stillPending.length;
            break;
        }

        pending = stillPending;
    }

    if (pending.length > 0 && totalFailed === 0) totalFailed += pending.length;

    console.log("LEARNING RESOURCE GENERATION FINISHED", {
        requestId,
        paperId: paper._id?.toString(),
        totalRequested: uniqueQuestionNumbers.length,
        totalSaved,
        remainingOrFailed: totalFailed,
        aiCalls: callNumber,
        executionTimeMs: Date.now() - startTime
    });
};



exports.getLearningResources = async (req, res) => {

    try {

        const { id } = req.params;

        const learning = await LearningVerification.findById(id);

        if (!learning) {

            return res.status(404).json({

                success: false,

                message: "Learning resource not found."

            });

        }

       return res.json({

    success: true,

    data: learning

});

    }

    catch (error) {

        console.error(error);

        return res.status(500).json({

            success: false,

            message: error.message

        });

    }

};
  
exports.getAllLearningResources = async (req, res) => {

    try {

        const { paperId } = req.params;

        const resources = await LearningVerification
            .find({ paper: paperId })
            .sort({ questionIndex: 1 })
            .select(
    "_id " +
    "questionIndex " +
    "topic " +
    "learningObjective " +
    "status " +
    "score " +
    "totalQuestions " +
    "scorePercentage " +
    "verifiedAt " +
    "videos " +
    "pdfs " +
    "videoSearchQuery " +
    "pdfSearchQuery"
);

        return res.status(200).json({

            success: true,

            total: resources.length,

            data: resources

        });

    }

    catch (error) {

        console.error(
            "getAllLearningResources Error:",
            error
        );

        return res.status(500).json({

            success: false,

            message: "Failed to fetch learning resources.",

            error: error.message

        });

    }

};

exports.createPaper = async (req, res) => {
  const requiredFields = [
    "subject",
    "syllabus",
    "chapter_from",
    //"chapter_to",
    "language",
    "no_of_question",
    "class",
  ];
  const missingFields = [];

  // Check for missing fields
  requiredFields.forEach((field) => {
    if (!req.body[field]) {
      missingFields.push(field);
    }
  });

  // If there are missing fields, return an error response
  if (missingFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: `The following fields are required: ${missingFields.join(", ")}`,
    });
  }
  const {
    class: className,
    subject,
    syllabus,
    chapter_from,
    //chapter_to,
    language,
    no_of_question,
    topics,
  } = req.body;

  const userId = req.user.id; // Set from auth middleware

  console.log('req.user:', req.user, 'userId:', userId);
  
  const filePath = req.file ? req.file.path : null; // File path from multer
//	const filePath = "https://myreview.website/Exowa_Frontend_New-main/"; // File path from multer
  try {

    let userTopicLimit = 1;
    let userChildLimit = 1;
    const isValidUserObjectId =
      typeof userId === "string" && mongoose.Types.ObjectId.isValid(userId);

    if (isValidUserObjectId) {
      const userRecord = await User.findById(userId)
        .select("topicLimit childLimit")
        .lean();

      if (userRecord) {
        if (
          typeof userRecord.topicLimit === "number" &&
          userRecord.topicLimit >= 0
        ) {
          userTopicLimit = userRecord.topicLimit;
        }
        if (
          typeof userRecord.childLimit === "number" &&
          userRecord.childLimit >= 0
        ) {
          userChildLimit = userRecord.childLimit;
        }
      }
    }

    const tokenTopicLimit = Number(
      req.user.topicLimit ?? req.user.topic_limit
    );
    if (Number.isInteger(tokenTopicLimit) && tokenTopicLimit >= 0) {
      userTopicLimit = tokenTopicLimit;
    }

    const tokenChildLimit = Number(
      req.user.childLimit ?? req.user.child_limit ?? req.user.childnumber
    );
    if (Number.isInteger(tokenChildLimit) && tokenChildLimit >= 0) {
      userChildLimit = tokenChildLimit;
    }

    const normalizedTopics = Array.isArray(topics)
      ? topics
      : topics !== undefined && topics !== null
      ? [topics]
      : [];

    const filteredTopics = normalizedTopics
      .map((topic) => (topic === null || topic === undefined ? "" : `${topic}`.trim()))
      .filter((topic) => topic.length > 0);

    if (filteredTopics.length > userTopicLimit && userTopicLimit >= 0) {
      return customErrorResponse(
        res,
        400,
        `Topic limit exceeded. You can only add up to ${userTopicLimit} topic${
          userTopicLimit === 1 ? "" : "s"
        }.`
      );
    }

    let generatedPapers = await getGenerateQuestion({
      className,
      subject,
      syllabus,
      chapter_from,
      //chapter_to,
      language,
      no_of_question,
    });

    const otp = Math.floor(10000 + Math.random() * 90000) //generateOTP(5);
    
    // Convert userId to ObjectId if it's a valid ObjectId string, otherwise use authorId only
    let authorObjectId = null;
    try {
      // Check if userId is a valid ObjectId format (24 hex characters)
      if (userId && typeof userId === 'string' && userId.length === 24 && /^[0-9a-fA-F]{24}$/.test(userId)) {
        authorObjectId = userId;
      }
    } catch (error) {
      console.log('Invalid ObjectId format for userId:', userId);
    }

    // set creator 
    
    const payload = {
      className,
      subject,
      syllabus,
      chapter_from,
      //chapter_to,
      language,
      authorId: userId,
      // author: userId,
      file: filePath,
      questions: generatedPapers,
      otp,
      no_of_question,
      topics: filteredTopics,
      topicLimit: userTopicLimit,
      childLimit: userChildLimit,
    };
    
    // Only set author if we have a valid ObjectId
    if (authorObjectId) {
      payload.author = authorObjectId;
      // payload.userId = authorObjectId;
    }

    
    const paper = new Paper(payload);
    await paper.save();
    return successResponse(res, 201, "Paper created successfully ", paper);
  } catch (error) {
    error.message ="Server is Busy Please Try Again Later, Thanks"
    return errorResponse(res, error);
  } 
};

exports.generateQuestionOTP = async (req, res) => {
  try {
    const { questionId } = req.params;
    const userId = req.user.id;

    if (!questionId) {
      return res.status(400).json({
        success: false,
        message: "Question ID is required.",
      });
    }

    const paper = await Paper.findById(questionId);
    if (!paper) {
      return res.status(404).json({
        success: false,
        message: "Question not found.",
      });
    }

    // const newOTP = generateOTP(5);
    const otp = Math.floor(10000 + Math.random() * 90000); //generateOTP(5);
    paper.otp = otp;
    await paper.save();

    return successResponse(res, 200, "OTP generated successfully", {
      questionId: paper._id,
      otp,
    });
  } catch (error) {
    return errorResponse(res, error);
  }
};

exports.getPapers = async (req, res) => {
  try {
    const DEFAULT_PAGE = 1;
    const DEFAULT_LIMIT = 10;
    const DEFAULT_SORT_FIELD = "createdAt";
    const DEFAULT_SORT_ORDER = -1; // Ascending

    const page =
      Math.max(DEFAULT_PAGE, parseInt(req.query.page)) || DEFAULT_PAGE;
    const limit =
      Math.min(100, Math.max(1, parseInt(req.query.limit))) || DEFAULT_LIMIT;
    const sortField = req.query.sort || DEFAULT_SORT_FIELD;
    const sortOrder = req.query.order === "desc" ? -1 : DEFAULT_SORT_ORDER;

    const searchKey = (req.query.search || "").trim();

    const userId = req.user.id; // Assuming `id` is available on `req.user`
	const user = userId;
   //const user = await User.findById(userId);
    const filter = { isDeleted: false };
    if (!user) {
      return successResponse(res, 404, "User not found");
    }
    // Add role-based filtering
    if (req.user.role === "parent" || req.user.role === "subadmin") {
      filter.authorId = userId;
    }

    // Add search condition
    if (searchKey) {
      filter.$or = [
        { subject: { $regex: searchKey, $options: "i" } },
        { syllabus: { $regex: searchKey, $options: "i" } },
        { language: { $regex: searchKey, $options: "i" } },
        { chapter_from: { $regex: searchKey, $options: "i" } },
        //{ chapter_to: { $regex: searchKey, $options: "i" } },
      ];
    }

    const total = await Paper.countDocuments(filter);
    const papers = await Paper.find(filter)
      .populate("author", "name email").populate("children", "name grade")
      .sort({ 'createdAt': -1 })
      .limit(limit)
      .skip((page - 1) * limit);

    const pagination = {
      current_page: page,
      per_page: limit,
      total,
      last_page: Math.ceil(total / limit),
      from: (page - 1) * limit + 1,
      to: Math.min(page * limit, total),
    };

    return successResponse(
      res,
      200,
      "Papers fetched successfully",
      papers,
      pagination
    );
  } catch (error) {
    console.error("Error fetching papers:", error);
    return errorResponse(res, 500, "Failed to fetch papers");
  }
};

exports.showPaper = async (req, res) => {
  const { id } = req.params;
  try {
    
    // Find the paper by ID and populate the author details
    const paper = await Paper.findById(id)
      .populate("author", "name email")
      .populate("children", "name grade");

      

    // If the paper doesn't exist, return a 404 response
    if (!paper) {
      return successResponse(res, 404, "Paper not found");
    }
    // Return the paper data in the response
    return successResponse(res, 200, "Paper fetched successfully", paper);
  } catch (error) {
    // Handle any server-side errors
	console.log(error);
    return errorResponse(res, error);
  }
};

exports.updatePaper = async (req, res) => {
  const { id } = req.params;
  const updates = req.body;
  // on paper update only author can update the paper and should pass the child id

  try {
    // Ensure updates is not empty
    if (Object.keys(updates).length === 0) {
      return successResponse(res, 400, "No fields provided for update");
    }
    const paper = await Paper.findByIdAndUpdate(id, updates, { new: true });

    if (!paper) {
      return successResponse(res, 404, "Paper not found");
    }

    return successResponse(res, 200, "Paper updated successfully", paper);
  } catch (error) {
    return errorResponse(res, error);
  }
};

exports.deletePaper = async (req, res) => {
  const { id } = req.params;
  try {
    const paper = await Paper.findByIdAndUpdate(
      id,
      { $set: { isDeleted: true } },
      { new: true } // Return the updated document
    );
    if (!paper) return successResponse(res, 404, "Paper not found");
    return successResponse(res, 201, "Paper deleted successfully!");
  } catch (error) {
    return errorResponse(res, error);
  }
};

// answer the question
exports.questionAnswer = async (req, res) => {

    const requestId =
        `QA-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    const startTime = Date.now();

    console.log("\n============================================================");
    console.log("QUESTION ANSWER REQUEST STARTED");
    console.log("============================================================");
    console.log("Request ID :", requestId);
    console.log("Time :", new Date().toISOString());

    try {

        //---------------------------------------------------
        // Request
        //---------------------------------------------------

        const {

            questionId,
            answers,
            userId,
            questionNumber

        } = req.body;

        console.log("Question ID :", questionId);
        console.log("User ID :", userId);
        console.log("Answer Count :", Array.isArray(answers) ? answers.length : 0);

        console.log("\n========== ANSWERS RECEIVED ==========");
        console.dir(answers, { depth: null });
        console.log("======================================");

        //---------------------------------------------------
        // Load Paper
        //---------------------------------------------------

        const paper =
            await Paper.findById(questionId);

        if (!paper) {

            console.error("Paper not found.");
            console.error("Request ID :", requestId);

            return customErrorResponse(
                res,
                400,
                "Invalid Paper"
            );

        }

        console.log("Paper Loaded Successfully");
        console.log("Paper ID :", paper._id.toString());
        console.log("Subject :", paper.subject);
        console.log("Class :", paper.className || paper.class);

        //---------------------------------------------------
        // Save Answers
        //---------------------------------------------------

        console.log("\nSaving Student Answers...");

        const updatedPaper =
            await Paper.findByIdAndUpdate(

                questionId,

                {

                    answers,

                    otp: null,

                    isLearningResourceGenerated: false,

                },

                {

                    new: true

                }

            );

        if (!updatedPaper) {

            console.error("Paper update failed.");

            return successResponse(
                res,
                404,
                "Paper not found"
            );

        }

        console.log("Answers Saved Successfully");

        //---------------------------------------------------
        // Prepare Response
        //---------------------------------------------------

        const responsePayload =

            updatedPaper?.toObject

                ? updatedPaper.toObject()

                : updatedPaper;

        //---------------------------------------------------
        // Detect Wrong Answers
        //---------------------------------------------------

        console.log("\nChecking Wrong Answers...");

        const questionNumbers =

            Array.isArray(answers)

                ? answers

                    .filter(answer => {

                        const question =

                            responsePayload.questions.find(

                                q =>

                                    Number(q.questionNumber) ===
                                    Number(answer.questionNumber)

                            );

                        if (!question) {

                            console.warn(
                                `Question ${answer.questionNumber} missing in paper`
                            );

                            return false;

                        }

                        const isWrong =
                            question.correctAnswer !== answer.option;

                        console.log(

                            `Q${answer.questionNumber}`,

                            "| Selected :", answer.option,

                            "| Correct :", question.correctAnswer,

                            "|",

                            isWrong ? "WRONG" : "CORRECT"

                        );

                        return isWrong;

                    })

                    .map(

                        answer => answer.questionNumber

                    )

                : [];

        //---------------------------------------------------
        // Manual Question
        //---------------------------------------------------

        if (

            questionNumber &&

            !questionNumbers.includes(questionNumber)

        ) {

            questionNumbers.push(questionNumber);

        }

        console.log("\nWrong Questions :");

        console.dir(

            questionNumbers,

            {

                depth: null

            }

        );

        //---------------------------------------------------
        // Background Learning
        //---------------------------------------------------

        if (

            questionNumbers.length > 0

        ) {

            console.log("\nLearning Resource Generation Triggered");

            setImmediate(() => {

                console.log(
                    "Background Learning Started..."
                );

                generateLearningResourcesSequentially(

                    responsePayload,

                    questionNumbers

                );

            });

        } else {

            console.log(
                "No wrong answers. Learning generation skipped."
            );

        }

        //---------------------------------------------------
        // Response
        //---------------------------------------------------

        const executionTime =
            Date.now() - startTime;

        console.log("\n============================================================");
        console.log("QUESTION ANSWER REQUEST COMPLETED");
        console.log("============================================================");
        console.log("Request ID :", requestId);
        console.log("Wrong Answers :", questionNumbers.length);
        console.log("Execution Time :", executionTime + " ms");
        console.log("============================================================\n");

        return successResponse(

            res,

            201,

            "Paper updated successfully",

            responsePayload

        );

    }

    catch (error) {

        console.error("\n============================================================");
        console.error("QUESTION ANSWER ERROR");
        console.error("============================================================");

        console.error("Request ID :", requestId);

        console.error(

            "Message :",

            error.message

        );

        console.error(error.stack);

        console.error("============================================================\n");

        return errorResponse(

            res,

            error

        );

    }

};

exports.getChildrenLogin = async (req, res) => {
  try {
    const { id } = req.params;
    //const { parentId, questionId, otp } = req.body;
	const { questionId, otp } = req.body;

    // Validate input
    if (!id || !questionId || !otp) {
      return res.status(400).json({ message: "Missing required fields." });
    }

    const child = await Children.findOne({
      _id: id,
    });

    if (!child) {
      return res.status(400).json({ message: "Child not found." });
    }

    // Fetch the question and parent details
    const question = await Paper.findById(questionId);
    //const parent = req.user.role;

    if (!question) {
      return res.status(404).json({ message: "Question not found." });
    }
    /*if (!parent) {
      return res.status(404).json({ message: "Parent not found." });
    } */
    // Validate OTP and IDs
    if (question.otp !== Number(otp)) {
      return res.status(400).json({ message: "Invalid or expired OTP." });
    }

    // Update the question to set OTP to null
    question.otp = null;
    await question.save();

    if (question.childrenId !== id) {
      return res
        .status(400)
        .json({ message: "This question is not assigned to the child." });
    }
    const token = jwt.sign({ id: id }, process.env.JWT_SECRET, {
      expiresIn: "1h",
    });

    res.status(200).json({
      token,
      user: { id: child._id, name: child.name, grade: child.grade },
    });
  } catch (error) {
    // Handle any server-side errors
    return errorResponse(res, error);
  }  
};

exports.questionAssign = async (req, res) => {
  try {
    // Extract query and body parameters
    const { questionId } = req.query;
    const { childId, url } = req.body;
    const userId = req.user.id;

    // Validate if the paper exists
    const paper = await Paper.findById(questionId);

    if (!paper) return customErrorResponse(res, 400, "Invalid Paper");
    // if (paper?.childrenId)
    //   return customErrorResponse(res, 400, "Paper already assigned to a child");

    // Validate if the user exists
    const parent = req.user.role;
    if (!parent) return customErrorResponse(res, 400, "Invalid Parent");

    const child = await Children.findById(childId);
    if (!child) return customErrorResponse(res, 400, "Child Parent");

    // Update the paper's answers and reset the OTP children childrenId
    const updatedPaper = await Paper.findByIdAndUpdate(
      questionId,
      { childrenId: childId, children: childId, url },
      { new: true }
    );

    return successResponse(
      res,
      201,
      "Assign Paper successfully ",
      updatedPaper
    );
  } catch (error) {
    return errorResponse(res, error);
  }
};

