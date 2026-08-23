-- Document Verification Schema
-- Note: identity_verified column is already in 0000_init.sql

-- Create user_verification table
CREATE TABLE IF NOT EXISTS "user_verification" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_id" TEXT NOT NULL UNIQUE REFERENCES "user"("id") ON DELETE CASCADE,
    "status" TEXT DEFAULT 'pending' NOT NULL,
    "address_match_score" INTEGER,
    "verified_at" INTEGER,
    "rejection_reason" TEXT,
    "created_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL,
    "updated_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

CREATE INDEX IF NOT EXISTS "user_verification_user_id_idx" ON "user_verification"("user_id");

-- Create document_verification table
CREATE TABLE IF NOT EXISTS "document_verification" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_verification_id" TEXT NOT NULL REFERENCES "user_verification"("id") ON DELETE CASCADE,
    "document_type" TEXT NOT NULL,
    "r2_key" TEXT NOT NULL,
    "original_filename" TEXT,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "status" TEXT DEFAULT 'uploaded' NOT NULL,
    "processing_error" TEXT,
    "created_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL,
    "updated_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

CREATE INDEX IF NOT EXISTS "document_verification_user_verification_id_idx" ON "document_verification"("user_verification_id");
CREATE INDEX IF NOT EXISTS "document_verification_document_type_idx" ON "document_verification"("document_type");

-- Create extracted_document_data table
CREATE TABLE IF NOT EXISTS "extracted_document_data" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "document_verification_id" TEXT NOT NULL UNIQUE REFERENCES "document_verification"("id") ON DELETE CASCADE,
    "extracted_data" TEXT NOT NULL,
    "confidence" INTEGER,
    "raw_response" TEXT,
    "created_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

CREATE INDEX IF NOT EXISTS "extracted_document_data_document_id_idx" ON "extracted_document_data"("document_verification_id");
