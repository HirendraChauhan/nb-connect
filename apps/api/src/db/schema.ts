import { sql, relations } from "drizzle-orm";
import {
	integer,
	text,
	sqliteTable,
	index,
} from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	emailVerified: integer("email_verified", { mode: "boolean" })
		.default(false)
		.notNull(),
	image: text("image"),
	twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).default(
		false
	),
	identityVerified: integer("identity_verified", { mode: "boolean" }).default(
		false
	),
	onboardingStep: text("onboarding_step").default("mfa_setup"), // mfa_setup|identity_verify|profile_setup|completed
	createdAt: integer("created_at", { mode: "timestamp_ms" })
		.default(sql`(unixepoch() * 1000)`)
		.notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" })
		.default(sql`(unixepoch() * 1000)`)
		.notNull(),
});

export const session = sqliteTable(
	"session",
	{
		id: text("id").primaryKey(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		token: text("token").notNull().unique(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [index("session_user_id_idx").on(table.userId)]
);

export const account = sqliteTable(
	"account",
	{
		id: text("id").primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: integer("access_token_expires_at", {
			mode: "timestamp_ms",
		}),
		refreshTokenExpiresAt: integer("refresh_token_expires_at", {
			mode: "timestamp_ms",
		}),
		scope: text("scope"),
		password: text("password"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("account_user_id_idx").on(table.userId)]
);

export const verification = sqliteTable(
	"verification",
	{
		id: text("id").primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("verification_identifier_idx").on(table.identifier)]
);

export const passkey = sqliteTable(
	"passkey",
	{
		id: text("id").primaryKey(),
		name: text("name"),
		publicKey: text("public_key").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		credentialID: text("credential_id").notNull(),
		counter: integer("counter").notNull(),
		deviceType: text("device_type").notNull(),
		backedUp: integer("backed_up", { mode: "boolean" }).notNull(),
		transports: text("transports"),
		createdAt: integer("created_at", { mode: "timestamp_ms" }),
		aaguid: text("aaguid"),
	},
	(table) => [
		index("passkey_user_id_idx").on(table.userId),
		index("passkey_credential_id_idx").on(table.credentialID),
	]
);

export const twoFactor = sqliteTable(
	"two_factor",
	{
		id: text("id").primaryKey(),
		secret: text("secret").notNull(),
		backupCodes: text("backup_codes").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("two_factor_secret_idx").on(table.secret),
		index("two_factor_user_id_idx").on(table.userId),
	]
);

// Document Verification Tables

export const userVerification = sqliteTable(
	"user_verification",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.unique()
			.references(() => user.id, { onDelete: "cascade" }),
		status: text("status").default("pending").notNull(),
		addressMatchScore: integer("address_match_score"),
		verifiedAt: integer("verified_at", { mode: "timestamp_ms" }),
		rejectionReason: text("rejection_reason"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("user_verification_user_id_idx").on(table.userId)]
);

export const documentVerification = sqliteTable(
	"document_verification",
	{
		id: text("id").primaryKey(),
		userVerificationId: text("user_verification_id")
			.notNull()
			.references(() => userVerification.id, { onDelete: "cascade" }),
		documentType: text("document_type").notNull(),
		r2Key: text("r2_key").notNull(),
		originalFilename: text("original_filename"),
		mimeType: text("mime_type").notNull(),
		fileSize: integer("file_size").notNull(),
		status: text("status").default("uploaded").notNull(),
		processingError: text("processing_error"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [
		index("document_verification_user_verification_id_idx").on(
			table.userVerificationId
		),
		index("document_verification_document_type_idx").on(table.documentType),
	]
);

export const extractedDocumentData = sqliteTable(
	"extracted_document_data",
	{
		id: text("id").primaryKey(),
		documentVerificationId: text("document_verification_id")
			.notNull()
			.unique()
			.references(() => documentVerification.id, { onDelete: "cascade" }),
		extractedData: text("extracted_data").notNull(),
		confidence: integer("confidence"),
		rawResponse: text("raw_response"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [
		index("extracted_document_data_document_id_idx").on(
			table.documentVerificationId
		),
	]
);

// User Profile Table (extended profile info confirmed after verification)

export const userProfile = sqliteTable(
	"user_profile",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.unique()
			.references(() => user.id, { onDelete: "cascade" }),
		// Name fields
		firstName: text("first_name"),
		middleName: text("middle_name"),
		lastName: text("last_name"),
		// Date of birth
		dateOfBirth: text("date_of_birth"), // YYYY-MM-DD format
		// Address fields
		addressStreet: text("address_street"),
		addressUnit: text("address_unit"),
		addressCity: text("address_city"),
		addressState: text("address_state"),
		addressPostalCode: text("address_postal_code"),
		addressCountry: text("address_country"),
		// Personal details
		gender: text("gender"), // male, female, non-binary, other, prefer-not-to-say
		pronouns: text("pronouns"), // he/him, she/her, they/them, custom
		customPronouns: text("custom_pronouns"), // if pronouns is "custom"
		languagesSpoken: text("languages_spoken"), // JSON array of language codes
		// Metadata
		profileCompleted: integer("profile_completed", { mode: "boolean" }).default(false),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("user_profile_user_id_idx").on(table.userId)]
);

// Relations for Document Verification

export const userProfileRelations = relations(userProfile, ({ one }) => ({
	user: one(user, {
		fields: [userProfile.userId],
		references: [user.id],
	}),
}));

export const userVerificationRelations = relations(userVerification, ({ one, many }) => ({
	user: one(user, {
		fields: [userVerification.userId],
		references: [user.id],
	}),
	documents: many(documentVerification),
}));

export const documentVerificationRelations = relations(documentVerification, ({ one }) => ({
	userVerification: one(userVerification, {
		fields: [documentVerification.userVerificationId],
		references: [userVerification.id],
	}),
	extractedData: one(extractedDocumentData, {
		fields: [documentVerification.id],
		references: [extractedDocumentData.documentVerificationId],
	}),
}));

export const extractedDocumentDataRelations = relations(extractedDocumentData, ({ one }) => ({
	document: one(documentVerification, {
		fields: [extractedDocumentData.documentVerificationId],
		references: [documentVerification.id],
	}),
}));

// Conversation History Tables

export const conversation = sqliteTable(
	"conversation",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		title: text("title"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
		deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
	},
	(table) => [index("conversation_user_id_idx").on(table.userId, table.updatedAt)]
);

export const message = sqliteTable(
	"message",
	{
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => conversation.id, { onDelete: "cascade" }),
		role: text("role", { enum: ["user", "assistant"] }).notNull(),
		content: text("content").notNull(),
		sources: text("sources"), // JSON array of source documents
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("message_conversation_id_idx").on(table.conversationId, table.createdAt)]
);

export const conversationRelations = relations(conversation, ({ one, many }) => ({
	user: one(user, {
		fields: [conversation.userId],
		references: [user.id],
	}),
	messages: many(message),
}));

export const messageRelations = relations(message, ({ one }) => ({
	conversation: one(conversation, {
		fields: [message.conversationId],
		references: [conversation.id],
	}),
}));

// Chat Suggestions Table (LLM-generated questions from city documents)

export const chatSuggestion = sqliteTable(
	"chat_suggestion",
	{
		id: text("id").primaryKey(),
		question: text("question").notNull(),
		language: text("language").notNull(), // "en" | "fr"
		sourceDocId: text("source_doc_id").notNull(),
		sourceUrl: text("source_url"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(unixepoch() * 1000)`)
			.notNull(),
	},
	(table) => [index("chat_suggestion_language_idx").on(table.language)]
);
