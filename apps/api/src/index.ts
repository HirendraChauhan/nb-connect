import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type {
	D1Database,
	R2Bucket,
	VectorizeIndex,
} from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";
import { eq, and, sql } from "drizzle-orm";
import {
	streamText,
	convertToModelMessages,
	createUIMessageStream,
	createUIMessageStreamResponse,
	stepCountIs,
	type UIMessage,
} from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { initAuth } from "./auth";
import * as schema from "./db/schema";
import {
	processDocumentWithGPT4o,
	arrayBufferToBase64,
} from "./services/document-processor";
import { compareAddresses, getMatchVerdict } from "./services/address-matcher";
import { createTransitDirectionsTool } from "./tools/transit-tool";
import type {
	DocumentType,
	ExtractedIdData,
	ExtractedBillData,
} from "./types/verification";

export interface Env {
	DB: D1Database;
	DOCUMENTS_BUCKET: R2Bucket;
	VECTORIZE_INDEX: VectorizeIndex;
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	FRONTEND_URL?: string;
	OPENROUTER_API_KEY: string;
	ELEVENLABS_API_KEY?: string;
	ELEVENLABS_AGENT_ID?: string;
	BOOST_LLM_API_KEY?: string;
	GOOGLE_MAPS_API_KEY?: string;
}

const app = new Hono<{ Bindings: Env }>();

// Helper to generate IDs
function generateId(): string {
	return crypto.randomUUID();
}

// CORS middleware - dynamic origin based on env
app.use("*", async (c, next) => {
	const origin = c.req.header("Origin");

	// Allow requests without Origin header (native mobile apps)
	if (!origin) {
		return next();
	}

	const allowedOrigins = [
		"http://localhost:3000",
		"http://localhost:3001",
		"http://localhost:8081", // Expo mobile web
		"http://localhost:8082", // Expo mobile web (alternate port)
		"http://localhost:8787",
		c.env.FRONTEND_URL,
	].filter(Boolean) as string[];

	// Check static origins or regex patterns for local network
	const isAllowed =
		allowedOrigins.includes(origin) ||
		/^http:\/\/192\.168\.\d+\.\d+:\d+$/.test(origin) ||
		/^http:\/\/10\.\d+\.\d+\.\d+:\d+$/.test(origin);

	const corsMiddleware = cors({
		origin: isAllowed ? origin : allowedOrigins[0],
		allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
		allowHeaders: ["Content-Type", "Authorization"],
		exposeHeaders: ["X-Conversation-Id"],
		credentials: true,
	});

	return corsMiddleware(c, next);
});

// Health check endpoint
app.get("/health", (c) => {
	return c.json({ status: "ok" });
});

// Auth handler - mount Better Auth on /api/auth/*
app.on(["POST", "GET", "OPTIONS"], "/api/auth/*", async (c) => {
	console.log(`[Auth] ${c.req.method} ${c.req.path}`);
	try {
		const auth = initAuth(c.env.DB, c.env);
		return auth.handler(c.req.raw);
	} catch (error) {
		console.error(`[Auth Error] ${c.req.method} ${c.req.path}:`, error);
		return c.json({ error: error instanceof Error ? error.message : "Auth handler error" }, 500);
	}
});

// Example protected route (requires authentication)
app.get("/api/protected", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	return c.json({
		message: "Protected data",
		user: session.user,
	});
});

// Get current user endpoint
app.get("/api/user", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json(null);
	}

	return c.json(session.user);
});

// ============================================
// Document Verification Endpoints
// ============================================

// POST /api/verify/upload - Upload document to R2
app.post("/api/verify/upload", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const formData = await c.req.formData();
		const file = formData.get("file") as File | null;
		const documentType = formData.get("documentType") as DocumentType | null;

		if (!file || !documentType) {
			return c.json({ error: "Missing file or document type" }, 400);
		}

		// Validate document type
		if (!["government_id", "utility_bill"].includes(documentType)) {
			return c.json({ error: "Invalid document type" }, 400);
		}

		// Validate file type
		const allowedTypes = [
			"image/jpeg",
			"image/png",
			"image/webp",
			"application/pdf",
		];
		if (!allowedTypes.includes(file.type)) {
			return c.json(
				{
					error:
						"Invalid file type. Allowed: JPEG, PNG, WebP, PDF",
				},
				400
			);
		}

		// Validate file size (10MB max)
		const maxSize = 10 * 1024 * 1024;
		if (file.size > maxSize) {
			return c.json({ error: "File too large. Maximum size: 10MB" }, 400);
		}

		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;

		// Get or create user_verification record
		let userVerification = await db.query.userVerification.findFirst({
			where: eq(schema.userVerification.userId, userId),
		});

		if (!userVerification) {
			const newId = generateId();
			await db.insert(schema.userVerification).values({
				id: newId,
				userId: userId,
				status: "pending",
			});
			userVerification = await db.query.userVerification.findFirst({
				where: eq(schema.userVerification.id, newId),
			});
		}

		if (!userVerification) {
			return c.json({ error: "Failed to create verification record" }, 500);
		}

		// Check if document of this type already exists
		const existingDoc = await db.query.documentVerification.findFirst({
			where: and(
				eq(
					schema.documentVerification.userVerificationId,
					userVerification.id
				),
				eq(schema.documentVerification.documentType, documentType)
			),
		});

		// If existing, delete the old one first
		if (existingDoc) {
			// Delete from R2
			await c.env.DOCUMENTS_BUCKET.delete(existingDoc.r2Key);
			// Delete from database (cascades to extracted_document_data)
			await db
				.delete(schema.documentVerification)
				.where(eq(schema.documentVerification.id, existingDoc.id));
		}

		// Upload to R2
		const r2Key = `${userId}/${documentType}/${generateId()}-${file.name}`;
		await c.env.DOCUMENTS_BUCKET.put(r2Key, file.stream(), {
			httpMetadata: { contentType: file.type },
			customMetadata: { userId, documentType },
		});

		// Create document_verification record
		const documentId = generateId();
		await db.insert(schema.documentVerification).values({
			id: documentId,
			userVerificationId: userVerification.id,
			documentType: documentType,
			r2Key: r2Key,
			originalFilename: file.name,
			mimeType: file.type,
			fileSize: file.size,
			status: "uploaded",
		});

		// Update user_verification status
		await db
			.update(schema.userVerification)
			.set({
				status: "documents_uploaded",
				updatedAt: new Date(),
			})
			.where(eq(schema.userVerification.id, userVerification.id));

		return c.json({
			success: true,
			documentId: documentId,
			status: "uploaded",
		});
	} catch (error) {
		console.error("Upload error:", error);
		return c.json(
			{
				error:
					error instanceof Error ? error.message : "Upload failed",
			},
			500
		);
	}
});

// POST /api/verify/process - Process document with GPT-4o
app.post("/api/verify/process", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const body = await c.req.json<{ documentId: string }>();
		const { documentId } = body;

		if (!documentId) {
			return c.json({ error: "Missing documentId" }, 400);
		}

		const db = drizzle(c.env.DB, { schema });

		// Get document record
		const document = await db.query.documentVerification.findFirst({
			where: eq(schema.documentVerification.id, documentId),
			with: {
				userVerification: true,
			},
		});

		if (!document) {
			return c.json({ error: "Document not found" }, 404);
		}

		// Verify ownership
		if (document.userVerification.userId !== session.user.id) {
			return c.json({ error: "Unauthorized" }, 401);
		}

		// Update status to processing
		await db
			.update(schema.documentVerification)
			.set({ status: "processing", updatedAt: new Date() })
			.where(eq(schema.documentVerification.id, documentId));

		// Fetch document from R2
		const r2Object = await c.env.DOCUMENTS_BUCKET.get(document.r2Key);
		if (!r2Object) {
			throw new Error("Document not found in storage");
		}

		// Convert to base64
		const arrayBuffer = await r2Object.arrayBuffer();
		const base64 = arrayBufferToBase64(arrayBuffer);

		// Process with GPT-4o
		const { data: extractedData, rawResponse } = await processDocumentWithGPT4o(
			base64,
			document.mimeType,
			document.documentType as DocumentType,
			c.env.OPENROUTER_API_KEY
		);

		// Store extracted data (don't store full rawResponse to avoid SQLite size limits)
		await db.insert(schema.extractedDocumentData).values({
			id: generateId(),
			documentVerificationId: documentId,
			extractedData: JSON.stringify(extractedData),
			confidence: 85,
			rawResponse: null,
		});

		// Update document status
		await db
			.update(schema.documentVerification)
			.set({ status: "processed", updatedAt: new Date() })
			.where(eq(schema.documentVerification.id, documentId));

		return c.json({
			success: true,
			documentId: documentId,
			extractedData: extractedData,
			status: "processed",
		});
	} catch (error) {
		console.error("Processing error:", error);

		// Update document status to failed if we have documentId
		try {
			const body = await c.req.json<{ documentId: string }>();
			if (body.documentId) {
				const db = drizzle(c.env.DB, { schema });
				await db
					.update(schema.documentVerification)
					.set({
						status: "failed",
						processingError:
							error instanceof Error ? error.message : "Unknown error",
						updatedAt: new Date(),
					})
					.where(eq(schema.documentVerification.id, body.documentId));
			}
		} catch {
			// Ignore secondary errors
		}

		return c.json(
			{
				error:
					error instanceof Error
						? error.message
						: "Processing failed",
			},
			500
		);
	}
});

// GET /api/verify/status - Get user's verification status
app.get("/api/verify/status", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;

		const userVerification = await db.query.userVerification.findFirst({
			where: eq(schema.userVerification.userId, userId),
			with: {
				documents: true,
			},
		});

		// Always return verified status - identity verification has been removed from the flow
		return c.json({
			status: "verified",
			documents: [],
			addressMatchScore: null,
			canComplete: true,
			rejectionReason: null,
		});
	} catch (error) {
		console.error("Status error:", error);
		return c.json(
			{
				error:
					error instanceof Error
						? error.message
						: "Failed to fetch status",
			},
			500
		);
	}
});

// POST /api/verify/complete - Finalize verification
app.post("/api/verify/complete", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;

		const userVerification = await db.query.userVerification.findFirst({
			where: eq(schema.userVerification.userId, userId),
			with: {
				documents: {
					with: {
						extractedData: true,
					},
				},
			},
		});

		if (!userVerification) {
			return c.json({ error: "No verification record found" }, 404);
		}

		// Find both documents
		const idDoc = userVerification.documents.find(
			(d) => d.documentType === "government_id"
		);
		const billDoc = userVerification.documents.find(
			(d) => d.documentType === "utility_bill"
		);

		if (!idDoc || !billDoc) {
			return c.json({ error: "Both documents must be uploaded" }, 400);
		}

		if (idDoc.status !== "processed" || billDoc.status !== "processed") {
			return c.json({ error: "Both documents must be processed" }, 400);
		}

		// Get extracted data
		const idExtracted = idDoc.extractedData;
		const billExtracted = billDoc.extractedData;

		if (!idExtracted || !billExtracted) {
			return c.json({ error: "Extracted data not found" }, 400);
		}

		// Parse extracted data
		const idData = JSON.parse(idExtracted.extractedData) as ExtractedIdData;
		const billData = JSON.parse(
			billExtracted.extractedData
		) as ExtractedBillData;

		// Compare addresses
		const matchResult = compareAddresses(
			idData.address,
			billData.serviceAddress
		);
		const verdict = getMatchVerdict(matchResult.score);

		// Update user_verification
		await db
			.update(schema.userVerification)
			.set({
				status: verdict.status,
				addressMatchScore: matchResult.score,
				verifiedAt: verdict.status === "verified" ? new Date() : null,
				rejectionReason: verdict.reason,
				updatedAt: new Date(),
			})
			.where(eq(schema.userVerification.id, userVerification.id));

		// Update user.identity_verified if verified
		if (verdict.status === "verified") {
			await db
				.update(schema.user)
				.set({ identityVerified: true })
				.where(eq(schema.user.id, userId));
		}

		return c.json({
			success: true,
			status: verdict.status,
			addressMatchScore: matchResult.score,
			rejectionReason: verdict.reason,
			matchDetails: {
				matchedFields: matchResult.matchedFields,
				unmatchedFields: matchResult.unmatchedFields,
			},
		});
	} catch (error) {
		console.error("Complete error:", error);
		return c.json(
			{
				error:
					error instanceof Error
						? error.message
						: "Verification completion failed",
			},
			500
		);
	}
});

// ==================== Profile Endpoints ====================

// GET /api/profile - Get user profile with pre-filled data from verification
app.get("/api/profile", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;

		// Get existing profile
		const profile = await db.query.userProfile.findFirst({
			where: eq(schema.userProfile.userId, userId),
		});

		// Get verification data to pre-fill if no profile exists
		let extractedData = null;
		if (!profile) {
			const userVerification = await db.query.userVerification.findFirst({
				where: eq(schema.userVerification.userId, userId),
				with: {
					documents: {
						with: {
							extractedData: true,
						},
					},
				},
			});

			if (userVerification) {
				const idDoc = userVerification.documents.find(
					(d) => d.documentType === "government_id"
				);
				if (idDoc?.extractedData) {
					extractedData = JSON.parse(idDoc.extractedData.extractedData);
				}
			}
		}

		// Parse name into parts if we have extracted data
		let prefillData = null;
		if (extractedData && extractedData.fullName) {
			const nameParts = extractedData.fullName.split(" ");
			prefillData = {
				firstName: nameParts[0] || null,
				middleName: nameParts.length > 2 ? nameParts.slice(1, -1).join(" ") : null,
				lastName: nameParts.length > 1 ? nameParts[nameParts.length - 1] : null,
				dateOfBirth: extractedData.dateOfBirth || null,
				addressStreet: extractedData.address?.street || null,
				addressUnit: extractedData.address?.unit || null,
				addressCity: extractedData.address?.city || null,
				addressState: extractedData.address?.state || null,
				addressPostalCode: extractedData.address?.postalCode || null,
				addressCountry: extractedData.address?.country || null,
			};
		}

		return c.json({
			profile: profile || null,
			prefillData: prefillData,
			profileCompleted: profile?.profileCompleted || false,
		});
	} catch (error) {
		console.error("Profile fetch error:", error);
		return c.json(
			{
				error:
					error instanceof Error ? error.message : "Failed to fetch profile",
			},
			500
		);
	}
});

// POST /api/profile - Create or update user profile
app.post("/api/profile", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;
		const body = await c.req.json<{
			firstName?: string;
			middleName?: string;
			lastName?: string;
			dateOfBirth?: string;
			addressStreet?: string;
			addressUnit?: string;
			addressCity?: string;
			addressState?: string;
			addressPostalCode?: string;
			addressCountry?: string;
			gender?: string;
			pronouns?: string;
			customPronouns?: string;
			languagesSpoken?: string[];
		}>();

		// Check if profile exists
		const existingProfile = await db.query.userProfile.findFirst({
			where: eq(schema.userProfile.userId, userId),
		});

		const profileData = {
			firstName: body.firstName || null,
			middleName: body.middleName || null,
			lastName: body.lastName || null,
			dateOfBirth: body.dateOfBirth || null,
			addressStreet: body.addressStreet || null,
			addressUnit: body.addressUnit || null,
			addressCity: body.addressCity || null,
			addressState: body.addressState || null,
			addressPostalCode: body.addressPostalCode || null,
			addressCountry: body.addressCountry || null,
			gender: body.gender || null,
			pronouns: body.pronouns || null,
			customPronouns: body.customPronouns || null,
			languagesSpoken: body.languagesSpoken
				? JSON.stringify(body.languagesSpoken)
				: null,
			profileCompleted: true,
			updatedAt: new Date(),
		};

		if (existingProfile) {
			await db
				.update(schema.userProfile)
				.set(profileData)
				.where(eq(schema.userProfile.id, existingProfile.id));
		} else {
			await db.insert(schema.userProfile).values({
				id: generateId(),
				userId: userId,
				...profileData,
			});
		}

		// Also update the user's name in the user table
		if (body.firstName || body.lastName) {
			const fullName = [body.firstName, body.middleName, body.lastName]
				.filter(Boolean)
				.join(" ");
			if (fullName) {
				await db
					.update(schema.user)
					.set({ name: fullName, updatedAt: new Date() })
					.where(eq(schema.user.id, userId));
			}
		}

		return c.json({
			success: true,
			profileCompleted: true,
		});
	} catch (error) {
		console.error("Profile update error:", error);
		return c.json(
			{
				error:
					error instanceof Error ? error.message : "Failed to update profile",
			},
			500
		);
	}
});

// ==================== Onboarding Endpoints ====================

// GET /api/onboarding/status - Get user's onboarding status
app.get("/api/onboarding/status", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;

		// Get user with related data
		const userData = await db.query.user.findFirst({
			where: eq(schema.user.id, userId),
		});

		if (!userData) {
			return c.json({ error: "User not found" }, 404);
		}

		// Get profile status
		const profile = await db.query.userProfile.findFirst({
			where: eq(schema.userProfile.userId, userId),
		});

		// Check for passkeys - having a passkey counts as MFA
		const userPasskeys = await db.query.passkey.findMany({
			where: eq(schema.passkey.userId, userId),
		});
		const hasPasskey = userPasskeys.length > 0;

		// MFA is enabled if either TOTP is set up OR a passkey is registered
		const mfaEnabled = userData.twoFactorEnabled || hasPasskey;
		const identityVerified = userData.identityVerified || false;
		const profileCompleted = profile?.profileCompleted || false;

		// Determine current step and progress
		// 2 steps: MFA (50%), Profile (100%) - Identity verification removed
		let currentStep = userData.onboardingStep || "mfa_setup";

		// Count completed steps (only MFA and Profile)
		const completedSteps = [mfaEnabled, profileCompleted].filter(Boolean).length;
		const progress = Math.round((completedSteps / 2) * 100);

		// Determine which step the user should be on (skip identity_verify)
		if (!mfaEnabled) {
			currentStep = "mfa_setup";
		} else if (!profileCompleted) {
			currentStep = "profile_setup";
		} else {
			currentStep = "completed";
		}

		return c.json({
			currentStep,
			progress,
			mfaEnabled,
			identityVerified: true, // Always return true to skip identity checks
			profileCompleted,
		});
	} catch (error) {
		console.error("Onboarding status error:", error);
		return c.json(
			{
				error:
					error instanceof Error
						? error.message
						: "Failed to fetch onboarding status",
			},
			500
		);
	}
});

// POST /api/onboarding/update-step - Update user's onboarding step
app.post("/api/onboarding/update-step", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const db = drizzle(c.env.DB, { schema });
		const userId = session.user.id;
		const body = await c.req.json<{ step: string }>();

		const validSteps = ["mfa_setup", "profile_setup", "completed"];
		if (!validSteps.includes(body.step)) {
			return c.json({ error: "Invalid step" }, 400);
		}

		await db
			.update(schema.user)
			.set({
				onboardingStep: body.step,
				updatedAt: new Date(),
			})
			.where(eq(schema.user.id, userId));

		return c.json({ success: true, step: body.step });
	} catch (error) {
		console.error("Update step error:", error);
		return c.json(
			{
				error:
					error instanceof Error
						? error.message
						: "Failed to update onboarding step",
			},
			500
		);
	}
});

// ==================== Suggestions Endpoint ====================

// GET /api/suggestions - Get random chat suggestions
app.get("/api/suggestions", async (c) => {
	try {
		const language = c.req.query("lang") || "en";
		const count = Math.min(Number.parseInt(c.req.query("count") || "4", 10), 10);

		// Validate language
		if (!["en", "fr"].includes(language)) {
			return c.json({ error: "Invalid language. Use 'en' or 'fr'" }, 400);
		}

		const db = drizzle(c.env.DB, { schema });

		// SQLite random selection with language filter
		const suggestions = await db
			.select({
				id: schema.chatSuggestion.id,
				question: schema.chatSuggestion.question,
			})
			.from(schema.chatSuggestion)
			.where(eq(schema.chatSuggestion.language, language))
			.orderBy(sql`RANDOM()`)
			.limit(count);

		return c.json({ suggestions });
	} catch (error) {
		console.error("Suggestions error:", error);
		return c.json(
			{ error: error instanceof Error ? error.message : "Failed to fetch suggestions" },
			500
		);
	}
});

// ==================== Voice Endpoints ====================

// GET /api/voice/token - Generate ElevenLabs conversation token for WebRTC
app.get("/api/voice/token", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });
	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_AGENT_ID) {
		console.error("ElevenLabs credentials not configured");
		return c.json({ error: "Voice service not configured" }, 500);
	}

	try {
		console.log("Fetching ElevenLabs token for agent:", c.env.ELEVENLABS_AGENT_ID);
		console.log("API key prefix:", c.env.ELEVENLABS_API_KEY?.substring(0, 10) + "...");

		// Use conversation token for WebRTC (lower latency than WebSocket)
		const response = await fetch(
			`https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=${c.env.ELEVENLABS_AGENT_ID}`,
			{
				method: "GET",
				headers: {
					"xi-api-key": c.env.ELEVENLABS_API_KEY,
				},
			}
		);

		console.log("ElevenLabs response status:", response.status);

		if (!response.ok) {
			const error = await response.text();
			console.error("ElevenLabs token error:", error);
			return c.json({ error: "Failed to get voice session" }, 500);
		}

		const data = await response.json() as { token: string };
		console.log("Token received, length:", data.token?.length);
		return c.json({
			conversationToken: data.token,
			agentId: c.env.ELEVENLABS_AGENT_ID
		});
	} catch (error) {
		console.error("Voice token error:", error);
		return c.json({ error: "Internal server error" }, 500);
	}
});

// Twilio webhook endpoint for inbound phone calls
app.post("/api/twilio/inbound", async (c) => {
	try {
		// Parse Twilio webhook form data
		const formData = await c.req.formData();
		const fromNumber = formData.get("From") as string;
		const toNumber = formData.get("To") as string;

		console.log("Twilio inbound call:", { from: fromNumber, to: toNumber });

		if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_AGENT_ID) {
			console.error("ElevenLabs credentials not configured");
			return c.text("Voice service not configured", 500);
		}

		// Register call with ElevenLabs
		const response = await fetch(
			"https://api.elevenlabs.io/v1/convai/twilio/register-call",
			{
				method: "POST",
				headers: {
					"xi-api-key": c.env.ELEVENLABS_API_KEY,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					agent_id: c.env.ELEVENLABS_AGENT_ID,
					from_number: fromNumber,
					to_number: toNumber,
					direction: "inbound",
					conversation_initiation_client_data: {
						dynamic_variables: {
							caller_number: fromNumber,
							source: "phone_call",
						},
					},
				}),
			}
		);

		if (!response.ok) {
			const error = await response.text();
			console.error("ElevenLabs register call error:", error);
			return c.text("Failed to register call", 500);
		}

		// Get TwiML response from ElevenLabs
		const twiml = await response.text();
		console.log("TwiML response received");

		// Return TwiML to Twilio
		return new Response(twiml, {
			headers: {
				"Content-Type": "application/xml",
			},
		});
	} catch (error) {
		console.error("Twilio webhook error:", error);
		return c.text("Internal server error", 500);
	}
});

// Twilio SMS webhook endpoint for incoming text messages
app.post("/api/twilio/sms", async (c) => {
	try {
		// Parse Twilio SMS webhook form data
		const formData = await c.req.formData();
		const messageBody = formData.get("Body") as string;
		const fromNumber = formData.get("From") as string;
		const toNumber = formData.get("To") as string;

		console.log("Twilio SMS received:", {
			from: fromNumber,
			to: toNumber,
			message: messageBody?.substring(0, 100),
		});

		if (!messageBody) {
			console.error("No message body in SMS");
			return c.text(
				'<?xml version="1.0" encoding="UTF-8"?><Response><Message>Sorry, I didn\'t receive your message. Please try again.</Message></Response>',
				200,
				{ "Content-Type": "application/xml" }
			);
		}

		// Use shared query processing (content filter, language detection, RAG)
		const processed = await processQueryForRAG(
			messageBody,
			c.env.VECTORIZE_INDEX,
			c.env.OPENROUTER_API_KEY
		);

		console.log("SMS query processed:", {
			isInappropriate: processed.isInappropriate,
			detectedLanguage: processed.detectedLanguage,
			hasContext: !!processed.context,
		});

		// Handle inappropriate content
		if (processed.isInappropriate && processed.funnyResponse) {
			const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(processed.funnyResponse)}</Message></Response>`;
			return c.text(twiml, 200, { "Content-Type": "application/xml" });
		}

		// Build system prompt with RAG context
		const languageInstruction = processed.isEnglish
			? "Respond in English."
			: `The user is writing in ${processed.detectedLanguage}. You MUST respond in ${processed.detectedLanguage}.`;

		const systemPrompt = `You are a helpful SMS assistant for the City of Fredericton.
Answer questions based on the following context from official city documents.
Be VERY concise - SMS messages should be brief (under 160 characters if possible).
Use simple formatting suitable for text messages.
${languageInstruction}

Context from Fredericton city documents:
${processed.context || "No relevant documents found."}`;

		// Create OpenRouter provider
		const openrouter = createOpenRouter({
			apiKey: c.env.OPENROUTER_API_KEY,
		});

		// Build tools object for transit directions
		const tools = c.env.GOOGLE_MAPS_API_KEY
			? { get_transit_directions: createTransitDirectionsTool(c.env.GOOGLE_MAPS_API_KEY) }
			: undefined;

		// Use AI SDK streamText with tools
		const result = streamText({
			model: openrouter("openai/gpt-4o-mini"),
			system: systemPrompt,
			messages: [{ role: "user", content: messageBody }],
			...(tools && { tools, stopWhen: stepCountIs(3) }),
			temperature: 0.7,
		});

		// Wait for complete response
		const responseText = await result.text;

		console.log("SMS response generated:", {
			length: responseText.length,
			preview: responseText.substring(0, 100),
		});

		// Return TwiML response
		const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(responseText)}</Message></Response>`;
		return c.text(twiml, 200, { "Content-Type": "application/xml" });
	} catch (error) {
		console.error("Twilio SMS error:", error);
		const errorTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response><Message>Sorry, I\'m having trouble processing your message right now. Please try again later.</Message></Response>';
		return c.text(errorTwiml, 200, { "Content-Type": "application/xml" });
	}
});

// Helper to escape XML special characters for TwiML
function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

// OpenAI-compatible interface for ElevenLabs Custom LLM
interface OpenAIChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

interface OpenAIChatRequest {
	model: string;
	messages: OpenAIChatMessage[];
	temperature?: number;
	max_tokens?: number;
	stream?: boolean;
}

// OpenAI-compatible endpoint for ElevenLabs Custom LLM (both paths for compatibility)
const handleChatCompletions = async (c: Context<{ Bindings: Env }>) => {
	console.log("=== Custom LLM Request ===");

	// Authenticate via Bearer token
	const authHeader = c.req.header("Authorization");
	const apiKey = authHeader?.replace("Bearer ", "");

	if (!c.env.BOOST_LLM_API_KEY) {
		console.error("BOOST_LLM_API_KEY not configured");
		return c.json({ error: { message: "Voice LLM not configured" } }, 500);
	}

	if (apiKey !== c.env.BOOST_LLM_API_KEY) {
		console.error("Invalid API key provided");
		return c.json({ error: { message: "Invalid API key" } }, 401);
	}

	console.log("Auth successful");

	try {
		const body = await c.req.json() as OpenAIChatRequest;
		const { messages, stream = true } = body;

		console.log("Request body:", { messageCount: messages?.length, stream, model: body.model });

		if (!messages || messages.length === 0) {
			return c.json({ error: { message: "No messages provided" } }, 400);
		}

		// Find the last user message
		const userMessages = messages.filter(m => m.role === "user");
		const lastUserMessage = userMessages[userMessages.length - 1];

		if (!lastUserMessage) {
			return c.json({ error: { message: "No user message found" } }, 400);
		}

		const userQuery = lastUserMessage.content;

		// For voice, check content filter but skip slow translation step
		// Let the main LLM handle multilingual input directly for faster responses
		const isInappropriate = containsInappropriateContent(userQuery);
		if (isInappropriate) {
			const funnyResponse = getRandomFunnyResponse();
			if (stream) {
				return createOpenAIStreamResponse(funnyResponse, body.model || "custom");
			}
			return c.json(createOpenAINonStreamResponse(funnyResponse, body.model || "custom"));
		}

		// Quick language detection without LLM call
		const isAsciiOnly = /^[\x00-\x7F]*$/.test(userQuery);
		const languageInstruction = isAsciiOnly
			? "Respond in English."
			: "Detect the language the user is speaking and respond in that same language.";

		// Skip RAG for voice - just let the LLM respond based on its knowledge
		// This reduces latency significantly for voice interactions
		const context = "";

		const voiceSystemPrompt = `You are a helpful voice assistant for the City of Fredericton, New Brunswick, Canada.
You help citizens with questions about city services, programs, events, permits, recycling, transit, and municipal information.

Guidelines for voice responses:
- Be friendly, professional, and CONCISE - keep responses brief and conversational
- Avoid long lists - summarize key points instead
- Don't mention URLs or links - say "check the city website" instead
- Use natural speech patterns suitable for voice
- ${languageInstruction}

For transit directions questions (e.g., "How do I get to X?" or "What bus goes to Y?"), use the get_transit_directions tool to get real-time transit information. Present the results conversationally.

For emergencies, direct users to call 911.
For non-emergency city services, suggest calling 506-460-2020.

Answer based on this context from official city documents:
${context || "No relevant documents found."}`;

		// Create OpenRouter provider
		const openrouter = createOpenRouter({
			apiKey: c.env.OPENROUTER_API_KEY,
		});

		// Build tools object - only include transit tool if API key is configured
		const tools = c.env.GOOGLE_MAPS_API_KEY
			? { get_transit_directions: createTransitDirectionsTool(c.env.GOOGLE_MAPS_API_KEY) }
			: undefined;

		// Filter and format messages for AI SDK
		// ElevenLabs may send roles like "user", "assistant", "system", or others
		const validMessages = messages
			.filter(m => m.role === "user" || m.role === "assistant")
			.map(m => ({
				role: m.role as "user" | "assistant",
				content: String(m.content || ""),
			}))
			.filter(m => m.content.length > 0);

		console.log("Valid messages:", validMessages.length);
		console.log("Last user message:", validMessages[validMessages.length - 1]?.content?.substring(0, 100));

		// Use AI SDK streamText with tools
		console.log("Starting AI SDK streamText...");
		const result = streamText({
			model: openrouter("openai/gpt-4o-mini"),
			system: voiceSystemPrompt,
			messages: validMessages,
			...(tools && { tools, stopWhen: stepCountIs(3) }), // Multi-step tool calling
			temperature: 0.7,
		});

		// Wait for the complete text (handles tool execution via stopWhen)
		console.log("Waiting for AI response...");
		const finalText = await result.text;
		console.log("AI response received, length:", finalText.length);

		// Return OpenAI-compatible streaming response
		return createOpenAIStreamResponse(finalText, body.model || "gpt-4o-mini");
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error);
		const errorStack = error instanceof Error ? error.stack : undefined;
		console.error("=== Voice LLM ERROR ===");
		console.error("Error message:", errorMessage);
		if (errorStack) console.error("Stack:", errorStack);

		// Return error as streaming response for ElevenLabs compatibility
		const errorText = `I'm having trouble processing that right now. Please try again.`;
		return createOpenAIStreamResponse(errorText, body.model || "gpt-4o-mini");
	}
};

// Register both paths for ElevenLabs compatibility
app.post("/v1/chat/completions", handleChatCompletions);
app.post("/chat/completions", handleChatCompletions);

// Helper to create OpenAI-format streaming response
function createOpenAIStreamResponse(text: string, model: string): Response {
	const encoder = new TextEncoder();
	const responseId = `chatcmpl-${crypto.randomUUID()}`;
	const created = Math.floor(Date.now() / 1000);

	const stream = new ReadableStream({
		start(controller) {
			// Send content chunk
			const chunk = {
				id: responseId,
				object: "chat.completion.chunk",
				created,
				model,
				choices: [{
					index: 0,
					delta: { content: text },
					finish_reason: null,
				}],
			};
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));

			// Send finish chunk
			const finishChunk = {
				id: responseId,
				object: "chat.completion.chunk",
				created,
				model,
				choices: [{
					index: 0,
					delta: {},
					finish_reason: "stop",
				}],
			};
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(finishChunk)}\n\n`));
			controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			controller.close();
		},
	});

	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"Connection": "keep-alive",
		},
	});
}

// Helper to create OpenAI-format non-streaming response
function createOpenAINonStreamResponse(text: string, model: string) {
	return {
		id: `chatcmpl-${crypto.randomUUID()}`,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [{
			index: 0,
			message: { role: "assistant", content: text },
			finish_reason: "stop",
		}],
		usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
	};
}

// ==================== Conversation History Endpoints ====================

// GET /api/conversations - List user's conversations
app.get("/api/conversations", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	const db = drizzle(c.env.DB);
	const limit = Math.min(Number(c.req.query("limit")) || 20, 100);
	const offset = Number(c.req.query("offset")) || 0;

	const conversations = await db
		.select({
			id: schema.conversation.id,
			title: schema.conversation.title,
			createdAt: schema.conversation.createdAt,
			updatedAt: schema.conversation.updatedAt,
		})
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.userId, session.user.id),
				sql`${schema.conversation.deletedAt} IS NULL`
			)
		)
		.orderBy(sql`${schema.conversation.updatedAt} DESC`)
		.limit(limit)
		.offset(offset);

	// Get total count
	const [{ count }] = await db
		.select({ count: sql<number>`COUNT(*)` })
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.userId, session.user.id),
				sql`${schema.conversation.deletedAt} IS NULL`
			)
		);

	return c.json({ conversations, total: count, limit, offset });
});

// GET /api/conversations/:id - Get conversation with messages
app.get("/api/conversations/:id", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	const conversationId = c.req.param("id");
	const db = drizzle(c.env.DB);

	// Fetch conversation
	const [conv] = await db
		.select()
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.id, conversationId),
				eq(schema.conversation.userId, session.user.id),
				sql`${schema.conversation.deletedAt} IS NULL`
			)
		);

	if (!conv) {
		return c.json({ error: "Conversation not found" }, 404);
	}

	// Fetch messages
	const messages = await db
		.select({
			id: schema.message.id,
			role: schema.message.role,
			content: schema.message.content,
			sources: schema.message.sources,
			createdAt: schema.message.createdAt,
		})
		.from(schema.message)
		.where(eq(schema.message.conversationId, conversationId))
		.orderBy(sql`${schema.message.createdAt} ASC`);

	// Parse sources JSON for each message
	const parsedMessages = messages.map((m) => ({
		...m,
		sources: m.sources ? JSON.parse(m.sources) : null,
	}));

	return c.json({
		id: conv.id,
		title: conv.title,
		createdAt: conv.createdAt,
		updatedAt: conv.updatedAt,
		messages: parsedMessages,
	});
});

// POST /api/conversations - Create new conversation
app.post("/api/conversations", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	const body = await c.req.json() as { title?: string };
	const db = drizzle(c.env.DB);
	const conversationId = generateId();

	await db.insert(schema.conversation).values({
		id: conversationId,
		userId: session.user.id,
		title: body.title || null,
	});

	return c.json({ id: conversationId }, 201);
});

// PATCH /api/conversations/:id - Update conversation title
app.patch("/api/conversations/:id", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	const conversationId = c.req.param("id");
	const body = await c.req.json() as { title: string };
	const db = drizzle(c.env.DB);

	// Verify ownership
	const [conv] = await db
		.select({ id: schema.conversation.id })
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.id, conversationId),
				eq(schema.conversation.userId, session.user.id),
				sql`${schema.conversation.deletedAt} IS NULL`
			)
		);

	if (!conv) {
		return c.json({ error: "Conversation not found" }, 404);
	}

	await db
		.update(schema.conversation)
		.set({
			title: body.title,
			updatedAt: new Date(),
		})
		.where(eq(schema.conversation.id, conversationId));

	return c.json({ success: true });
});

// DELETE /api/conversations/:id - Soft delete conversation
app.delete("/api/conversations/:id", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	const conversationId = c.req.param("id");
	const db = drizzle(c.env.DB);

	// Verify ownership
	const [conv] = await db
		.select({ id: schema.conversation.id })
		.from(schema.conversation)
		.where(
			and(
				eq(schema.conversation.id, conversationId),
				eq(schema.conversation.userId, session.user.id),
				sql`${schema.conversation.deletedAt} IS NULL`
			)
		);

	if (!conv) {
		return c.json({ error: "Conversation not found" }, 404);
	}

	// Soft delete
	await db
		.update(schema.conversation)
		.set({ deletedAt: new Date() })
		.where(eq(schema.conversation.id, conversationId));

	return c.json({ success: true });
});

// ==================== Chat Endpoints ====================

interface DocMetadata {
	id: string;
	title: string;
	date: string;
	language: "en" | "fr";
	sourceUrl: string;
	breadcrumb: string;
	content?: string; // Document content snippet for RAG context
}

// Generate embedding via OpenRouter
async function generateQueryEmbedding(
	text: string,
	apiKey: string
): Promise<number[]> {
	const response = await fetch("https://openrouter.ai/api/v1/embeddings", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			model: "openai/text-embedding-3-small",
			input: text,
		}),
	});

	if (!response.ok) {
		const errorBody = await response.text();
		throw new Error(`Embedding API error: ${response.status} - ${errorBody}`);
	}

	const data = (await response.json()) as {
		data: Array<{ embedding: number[] }>;
	};
	return data.data[0].embedding;
}

// Extract text from UI message parts
function getTextFromMessage(message: UIMessage): string {
	if (!message.parts) return "";
	return message.parts
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("");
}

// Content filter for inappropriate requests
// Be careful not to flag legitimate city service queries (e.g., "drug enforcement", "bomb threat procedures")
const INAPPROPRIATE_PATTERNS = [
	// Explicit content
	/\b(porn|xxx|nude|naked|sex|sexy|erotic|nsfw|hentai|onlyfans)\b/i,
	// Vulgar language (common profanity)
	/\b(fuck|shit|bitch|cunt|dick|cock|pussy|whore|slut)\b/i,
	// French vulgar
	/\b(merde|putain|salope|connard|encul[eé]|tabarnac|calisse|crisse)\b/i,
	// Specific drugs (not "drug" alone - that could be legitimate city queries)
	/\b(cocaine|heroin|meth|fentanyl)\b/i,
	// Violence - more specific patterns
	/\b(kill\s+(someone|people|myself)|how\s+to\s+(murder|bomb))\b/i,
];

const FUNNY_RESPONSES = [
	"Whoa there! I'm a city services assistant, not a therapist for your... creative urges. How about we discuss recycling schedules instead? Much more exciting, I promise! 🚮",
	"I appreciate your enthusiasm, but I'm trained on parking bylaws and transit schedules, not... whatever that was. Let's keep it PG, shall we? 🚌",
	"Error 418: I'm a teapot, not that kind of bot. May I interest you in some information about building permits instead? 🏗️",
	"My training data is literally municipal documents. The spiciest thing I know about is the hot sauce selection at local restaurants. How can I actually help you today? 🌶️",
	"I'm going to pretend I didn't read that. Fun fact: Did you know Fredericton has over 80 parks? Let's talk about those instead! 🌳",
	"Beep boop. Inappropriate content detected. Initiating redirect to... literally anything else. What city service can I help you with? 🤖",
];

function containsInappropriateContent(text: string): boolean {
	return INAPPROPRIATE_PATTERNS.some((pattern) => pattern.test(text));
}

function getRandomFunnyResponse(): string {
	return FUNNY_RESPONSES[Math.floor(Math.random() * FUNNY_RESPONSES.length)];
}

// Create a streaming response for the AI SDK useChat hook using official utilities
function createSimpleTextStreamResponse(text: string): Response {
	return createUIMessageStreamResponse({
		status: 200,
		stream: createUIMessageStream({
			execute({ writer }) {
				writer.write({
					type: "text",
					value: text,
				});
			},
		}),
	});
}

// Detect language and translate to English using LLM
// Returns { detectedLanguage: string, englishQuery: string, isEnglish: boolean }
async function detectAndTranslate(
	text: string,
	apiKey: string
): Promise<{ detectedLanguage: string; englishQuery: string; isEnglish: boolean }> {
	// Quick check for obvious English text (ASCII only)
	// If it's all ASCII characters, it's very likely English - skip the LLM call
	const isAsciiOnly = /^[\x00-\x7F]*$/.test(text);

	if (isAsciiOnly) {
		return { detectedLanguage: "English", englishQuery: text, isEnglish: true };
	}

	// Use LLM to detect language and translate non-ASCII text
	const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			model: "openai/gpt-4o-mini",
			messages: [
				{
					role: "system",
					content: `You are a language detection and translation assistant.
Analyze the user's message and respond with ONLY a JSON object (no markdown, no explanation):
{"language": "detected language name in English", "english": "English translation of the message"}

Examples:
- Input: "Bonjour, comment ça va?" → {"language": "French", "english": "Hello, how are you?"}
- Input: "¿Dónde está la biblioteca?" → {"language": "Spanish", "english": "Where is the library?"}
- Input: "リサイクルについて" → {"language": "Japanese", "english": "About recycling"}`,
				},
				{ role: "user", content: text },
			],
			max_tokens: 200,
			temperature: 0,
		}),
	});

	if (!response.ok) {
		console.error("Translation API error:", response.status);
		// Fallback: assume English
		return { detectedLanguage: "Unknown", englishQuery: text, isEnglish: true };
	}

	const data = await response.json() as {
		choices: Array<{ message: { content: string } }>;
	};

	const content = data.choices[0]?.message?.content || "";

	try {
		// Parse JSON response
		const parsed = JSON.parse(content.trim());
		const isEnglish = parsed.language?.toLowerCase() === "english";
		return {
			detectedLanguage: parsed.language || "Unknown",
			englishQuery: parsed.english || text,
			isEnglish,
		};
	} catch {
		console.error("Failed to parse translation response:", content);
		return { detectedLanguage: "Unknown", englishQuery: text, isEnglish: true };
	}
}

// ==================== Shared Query Processing ====================

interface RAGSource {
	title: string;
	url: string | null;
	date: string | null;
}

interface ProcessedQuery {
	isInappropriate: boolean;
	funnyResponse?: string;
	detectedLanguage: string;
	englishQuery: string;
	isEnglish: boolean;
	context: string;
	sources: RAGSource[];
}

/**
 * Shared query processing for both chat and voice endpoints.
 * Handles content filtering, language detection, and RAG retrieval.
 */
async function processQueryForRAG(
	query: string,
	vectorizeIndex: VectorizeIndex,
	openrouterApiKey: string
): Promise<ProcessedQuery> {
	// Step 1: Content filtering
	const isInappropriate = containsInappropriateContent(query);
	if (isInappropriate) {
		return {
			isInappropriate: true,
			funnyResponse: getRandomFunnyResponse(),
			detectedLanguage: "Unknown",
			englishQuery: query,
			isEnglish: true,
			context: "",
			sources: [],
		};
	}

	// Step 2: Language detection and translation
	const { detectedLanguage, englishQuery, isEnglish } = await detectAndTranslate(
		query,
		openrouterApiKey
	);

	// Step 3: RAG retrieval with error handling
	let context = "";
	let sources: RAGSource[] = [];

	try {
		// Generate embedding for the English query
		const queryEmbedding = await generateQueryEmbedding(englishQuery, openrouterApiKey);

		// Query Vectorize for similar documents
		const vectorResults = await vectorizeIndex.query(queryEmbedding, {
			topK: 20,
			returnMetadata: "all",
		});

		// Filter to English documents and take top 5
		const filteredMatches = vectorResults.matches
			.filter((match) => {
				const meta = match.metadata as unknown as DocMetadata;
				return meta?.language === "en";
			})
			.slice(0, 5);

		// Sort by date (most recent first)
		const sortedMatches = [...filteredMatches].sort((a, b) => {
			const dateA = (a.metadata as unknown as DocMetadata)?.date || "";
			const dateB = (b.metadata as unknown as DocMetadata)?.date || "";
			return dateB.localeCompare(dateA);
		});

		// Build context and sources
		const contextParts: string[] = [];
		for (const match of sortedMatches) {
			const meta = match.metadata as unknown as DocMetadata;
			if (meta) {
				const content = meta.content || "(No content available)";
				contextParts.push(
					`Document: ${meta.title || meta.breadcrumb}\nDate: ${meta.date || "Unknown"}\nSource URL: ${meta.sourceUrl || "N/A"}\n\nContent:\n${content}`
				);
				sources.push({
					title: meta.title || meta.breadcrumb || "Unknown",
					url: meta.sourceUrl || null,
					date: meta.date || null,
				});
			}
		}
		context = contextParts.join("\n\n---\n\n");
	} catch (ragError) {
		console.error("RAG retrieval failed (continuing without context):", ragError);
		// Continue without document context - the LLM can still provide general assistance
	}

	return {
		isInappropriate: false,
		detectedLanguage,
		englishQuery,
		isEnglish,
		context,
		sources,
	};
}

// POST /api/chat - RAG chatbot endpoint using AI SDK
app.post("/api/chat", async (c) => {
	const auth = initAuth(c.env.DB, c.env);
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	if (!session) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	try {
		const body = await c.req.json();
		const { messages, conversationId: inputConversationId } = body as {
			messages: UIMessage[];
			conversationId?: string;
		};

		if (!messages || messages.length === 0) {
			return c.json({ error: "No messages provided" }, 400);
		}

		const lastMessage = messages[messages.length - 1];
		if (lastMessage.role !== "user") {
			return c.json({ error: "Last message must be from user" }, 400);
		}

		const userQuery = getTextFromMessage(lastMessage);
		if (!userQuery) {
			return c.json({ error: "Empty message content" }, 400);
		}

		const db = drizzle(c.env.DB);
		let conversationId = inputConversationId;
		const isNewConversation = !conversationId;

		// Create or verify conversation
		if (conversationId) {
			// Verify conversation exists and belongs to user
			const [existingConv] = await db
				.select({ id: schema.conversation.id })
				.from(schema.conversation)
				.where(
					and(
						eq(schema.conversation.id, conversationId),
						eq(schema.conversation.userId, session.user.id),
						sql`${schema.conversation.deletedAt} IS NULL`
					)
				);

			if (!existingConv) {
				return c.json({ error: "Conversation not found" }, 404);
			}
		} else {
			// Create new conversation
			conversationId = generateId();
			await db.insert(schema.conversation).values({
				id: conversationId,
				userId: session.user.id,
				title: null, // Will be set after first response
			});
		}

		// Save user message
		const userMessageId = generateId();
		await db.insert(schema.message).values({
			id: userMessageId,
			conversationId,
			role: "user",
			content: userQuery,
		});

		// Update conversation timestamp
		await db
			.update(schema.conversation)
			.set({ updatedAt: new Date() })
			.where(eq(schema.conversation.id, conversationId));

		// Use shared query processing (content filter, language detection, RAG)
		const processed = await processQueryForRAG(
			userQuery,
			c.env.VECTORIZE_INDEX,
			c.env.OPENROUTER_API_KEY
		);

		console.log("Query processed:", {
			query: userQuery.slice(0, 50),
			isInappropriate: processed.isInappropriate,
			detectedLanguage: processed.detectedLanguage,
			isEnglish: processed.isEnglish,
			hasContext: !!processed.context,
			sourceCount: processed.sources.length,
		});

		// Handle inappropriate content
		if (processed.isInappropriate && processed.funnyResponse) {
			return createSimpleTextStreamResponse(processed.funnyResponse);
		}

		// Build system prompt with RAG context - instruct to respond in user's language
		const languageInstruction = processed.isEnglish
			? "Respond in English."
			: `The user is writing in ${processed.detectedLanguage}. You MUST respond in ${processed.detectedLanguage}. Do not respond in English unless the user wrote in English.`;

		const systemPrompt = `You are a helpful assistant for the City of Fredericton.
Answer questions based on the following context from official city documents.
Prefer information from more recent documents (check the Date field). If documents have conflicting information, prioritize the most recent one.
If you don't know the answer based on the context provided, say so honestly.
Be concise but helpful. Format responses with markdown when appropriate.
${languageInstruction}

For transit directions questions (e.g., "How do I get to X?" or "What bus goes to Y?"), use the get_transit_directions tool to get real-time transit information.

IMPORTANT: At the end of your response, ALWAYS include a "Sources" section listing the relevant Source URLs from the context documents you used. Format it as:

**Sources:**
- [Document Title](URL) (Date)

Only include sources you actually referenced in your answer. Use the EXACT Source URLs provided - do not modify them.

Context from Fredericton city documents:
${processed.context || "No relevant documents found."}`;

		// Use sources from shared processing
		const sources = processed.sources;

		// Create OpenRouter provider
		const openrouter = createOpenRouter({
			apiKey: c.env.OPENROUTER_API_KEY,
		});

		// Build tools object - only include transit tool if API key is configured
		const chatTools = c.env.GOOGLE_MAPS_API_KEY
			? { get_transit_directions: createTransitDirectionsTool(c.env.GOOGLE_MAPS_API_KEY) }
			: undefined;

		// Prepare message ID for assistant response
		const assistantMessageId = generateId();
		const finalConversationId = conversationId;

		// Use AI SDK streamText with tools and onFinish callback
		const result = streamText({
			model: openrouter("openai/gpt-4o-mini"),
			system: systemPrompt,
			messages: await convertToModelMessages(messages),
			...(chatTools && { tools: chatTools, stopWhen: stepCountIs(3) }), // Multi-step tool calling
			onFinish: async ({ text }) => {
				try {
					// Save assistant message
					await db.insert(schema.message).values({
						id: assistantMessageId,
						conversationId: finalConversationId,
						role: "assistant",
						content: text,
						sources: JSON.stringify(sources),
					});

					// Auto-generate title for new conversations from first user message
					if (isNewConversation) {
						const title = userQuery.slice(0, 100) + (userQuery.length > 100 ? "..." : "");
						await db
							.update(schema.conversation)
							.set({ title })
							.where(eq(schema.conversation.id, finalConversationId));
					}

					// Update conversation timestamp
					await db
						.update(schema.conversation)
						.set({ updatedAt: new Date() })
						.where(eq(schema.conversation.id, finalConversationId));
				} catch (err) {
					console.error("Failed to save assistant message:", err);
				}
			},
		});

		// Return stream with conversation ID in headers
		const response = result.toUIMessageStreamResponse();
		response.headers.set("X-Conversation-Id", finalConversationId);
		return response;
	} catch (error) {
		console.error("Chat error:", error);

		// Return user-friendly error messages instead of raw error details
		const errorMessage = error instanceof Error ? error.message : String(error);
		let userMessage = "I'm having trouble responding right now. Please try again.";

		if (errorMessage.includes("embedding") || errorMessage.includes("OpenRouter")) {
			userMessage = "I'm having trouble processing your question. Please try again.";
		} else if (errorMessage.includes("database") || errorMessage.includes("D1")) {
			userMessage = "I'm having trouble saving this conversation. Please try again.";
		} else if (errorMessage.includes("Unauthorized") || errorMessage.includes("auth")) {
			userMessage = "Your session may have expired. Please refresh the page.";
		}

		return c.json({ error: userMessage }, 500);
	}
});

// 404 handler
app.notFound((c) => {
	return c.json({ error: "Not Found" }, 404);
});

export default app;
