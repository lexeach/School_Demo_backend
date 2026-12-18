# Learning Resource Timeout and Partial-Save Fix

## Changes
- Learning explanations are generated one question at a time instead of one large request for the entire paper.
- Each completed question is saved immediately. A later question failure does not discard earlier saved explanations.
- Failed questions are logged individually and do not stop processing of remaining questions.
- Single-question AI responses are normalized from the existing `{ questions: [...] }` JSON response format.
- Application timeout defaults to 90 seconds; OpenAI SDK request timeout defaults to 120 seconds.

## Optional Render environment variables
- `LEARNING_RESOURCE_AI_TIMEOUT_MS=90000`
- `OPENAI_REQUEST_TIMEOUT_MS=120000`

No database schema or migration is required. Existing `LearningVerification` records and question indexes are retained.
