# R3 Multilingual Verification Fix

## What changed
- R3 verification-question duplicate detection now preserves Unicode letters, combining marks, and digits.
- Hindi and other non-Latin questions are no longer reduced to empty/identical fingerprints during fresh-question filtering.
- The shared R3 verification prompt explicitly requires all question and option text to follow the paper's requested language (or infer it from the original question if missing).

## Files changed
- `controllers/r3Factor.controller.js`
- `utils/ai/prompts.js`

## Deployment
Deploy this updated backend to Render. No frontend changes or database migration are required.
Existing R3 factor records, question IDs, attempts, and attempt history are preserved.
