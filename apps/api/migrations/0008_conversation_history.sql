-- Migration: Conversation History
-- Description: Add tables for storing chatbot conversation history

-- Conversations table - stores conversation metadata
CREATE TABLE IF NOT EXISTS conversation (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    title TEXT, -- Auto-generated from first message or user-provided
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    deleted_at INTEGER -- Soft delete timestamp
);

-- Index for listing user's conversations (most recent first)
CREATE INDEX IF NOT EXISTS idx_conversation_user_id ON conversation(user_id, updated_at DESC);

-- Messages table - stores individual messages in conversations
CREATE TABLE IF NOT EXISTS message (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    sources TEXT, -- JSON array of source documents (for assistant messages)
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- Index for fetching messages in a conversation
CREATE INDEX IF NOT EXISTS idx_message_conversation_id ON message(conversation_id, created_at ASC);
