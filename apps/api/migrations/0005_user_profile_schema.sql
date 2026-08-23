-- User Profile table for extended profile information
CREATE TABLE IF NOT EXISTS "user_profile" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_id" TEXT NOT NULL UNIQUE REFERENCES "user"("id") ON DELETE CASCADE,
    "first_name" TEXT,
    "middle_name" TEXT,
    "last_name" TEXT,
    "date_of_birth" TEXT,
    "address_street" TEXT,
    "address_unit" TEXT,
    "address_city" TEXT,
    "address_state" TEXT,
    "address_postal_code" TEXT,
    "address_country" TEXT,
    "gender" TEXT,
    "pronouns" TEXT,
    "custom_pronouns" TEXT,
    "languages_spoken" TEXT,
    "profile_completed" INTEGER DEFAULT 0,
    "created_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL,
    "updated_at" INTEGER DEFAULT (unixepoch() * 1000) NOT NULL
);

CREATE INDEX IF NOT EXISTS "user_profile_user_id_idx" ON "user_profile"("user_id");
