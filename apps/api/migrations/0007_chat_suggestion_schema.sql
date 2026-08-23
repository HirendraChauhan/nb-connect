-- Chat Suggestion table for dynamic question suggestions
CREATE TABLE IF NOT EXISTS "chat_suggestion" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "question" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "source_doc_id" TEXT NOT NULL,
    "source_url" TEXT,
    "created_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

-- Index for language filtering (critical for random selection performance)
CREATE INDEX IF NOT EXISTS "chat_suggestion_language_idx" ON "chat_suggestion"("language");
