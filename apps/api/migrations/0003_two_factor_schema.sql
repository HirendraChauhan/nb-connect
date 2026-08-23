-- Two-Factor Authentication Schema
-- Note: two_factor_enabled column is already in 0000_init.sql

-- Create two_factor table
CREATE TABLE IF NOT EXISTS "two_factor" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "secret" TEXT NOT NULL,
    "backup_codes" TEXT NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
);

-- Create indexes for two_factor table
CREATE INDEX IF NOT EXISTS "two_factor_secret_idx" ON "two_factor"("secret");
CREATE INDEX IF NOT EXISTS "two_factor_user_id_idx" ON "two_factor"("user_id");
