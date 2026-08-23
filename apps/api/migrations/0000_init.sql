-- User table (snake_case to match Drizzle schema)
CREATE TABLE IF NOT EXISTS "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"email_verified" integer NOT NULL DEFAULT 0,
	"image" text,
	"two_factor_enabled" integer DEFAULT 0,
	"identity_verified" integer DEFAULT 0,
	"onboarding_step" text DEFAULT 'mfa_setup',
	"created_at" integer NOT NULL DEFAULT (unixepoch() * 1000),
	"updated_at" integer NOT NULL DEFAULT (unixepoch() * 1000)
);

-- Session table
CREATE TABLE IF NOT EXISTS "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" integer NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" integer NOT NULL DEFAULT (unixepoch() * 1000),
	"updated_at" integer NOT NULL DEFAULT (unixepoch() * 1000),
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);

-- Account table (for OAuth)
CREATE TABLE IF NOT EXISTS "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" integer,
	"refresh_token_expires_at" integer,
	"scope" text,
	"password" text,
	"created_at" integer NOT NULL DEFAULT (unixepoch() * 1000),
	"updated_at" integer NOT NULL DEFAULT (unixepoch() * 1000),
	FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);

-- Create composite primary key for account table
CREATE UNIQUE INDEX IF NOT EXISTS "account_user_id_provider_id_account_id_key" ON "account"("user_id", "provider_id", "account_id");

-- Verification table (for email verification, password reset, etc.)
CREATE TABLE IF NOT EXISTS "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" integer NOT NULL,
	"created_at" integer DEFAULT (unixepoch() * 1000),
	"updated_at" integer DEFAULT (unixepoch() * 1000)
);

-- Create indexes for common queries
CREATE INDEX IF NOT EXISTS "user_email_idx" ON "user"("email");
CREATE INDEX IF NOT EXISTS "session_user_id_idx" ON "session"("user_id");
CREATE INDEX IF NOT EXISTS "session_token_idx" ON "session"("token");
CREATE INDEX IF NOT EXISTS "account_user_id_idx" ON "account"("user_id");
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification"("identifier");
