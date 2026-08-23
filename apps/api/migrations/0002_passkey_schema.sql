-- Passkey/WebAuthn Schema
CREATE TABLE IF NOT EXISTS "passkey" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT,
    "public_key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "credential_id" TEXT NOT NULL,
    "counter" INTEGER NOT NULL,
    "device_type" TEXT NOT NULL,
    "backed_up" INTEGER NOT NULL,
    "transports" TEXT,
    "created_at" INTEGER,
    "aaguid" TEXT
);

-- Indexes
CREATE INDEX IF NOT EXISTS "passkey_user_id_idx" ON "passkey"("user_id");
CREATE INDEX IF NOT EXISTS "passkey_credential_id_idx" ON "passkey"("credential_id");
