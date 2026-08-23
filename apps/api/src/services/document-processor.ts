import { createOpenAI } from "@ai-sdk/openai";
import { generateObject } from "ai";
import { z } from "zod";
import type {
	DocumentType,
	ExtractedIdData,
	ExtractedBillData,
} from "../types/verification";

// Zod schemas for structured output extraction

const ExtractedAddressSchema = z.object({
	street: z.string().nullable().describe("Street address including house number"),
	unit: z.string().nullable().describe("Apartment, suite, or unit number if present"),
	city: z.string().nullable().describe("City name"),
	state: z.string().nullable().describe("State, province, or region"),
	postalCode: z.string().nullable().describe("ZIP code or postal code"),
	country: z.string().nullable().describe("Country name or code"),
});

const ExtractedIdDataSchema = z.object({
	fullName: z.string().nullable().describe("Full name as shown on the ID (first, middle if present, and last name)"),
	dateOfBirth: z.string().nullable().describe("Date of birth in YYYY-MM-DD format"),
	address: ExtractedAddressSchema.nullable().describe("Address shown on the ID"),
	documentNumber: z.string().nullable().describe("License number, passport number, or other document identifier"),
	expiryDate: z.string().nullable().describe("Document expiration date in YYYY-MM-DD format"),
	documentType: z.string().nullable().describe("Type of document: drivers_license, passport, state_id, national_id, etc."),
});

const ExtractedBillDataSchema = z.object({
	accountHolderName: z.string().nullable().describe("Name of the person the bill is addressed to"),
	serviceAddress: ExtractedAddressSchema.nullable().describe("Address where the utility service is provided (not billing address)"),
	billDate: z.string().nullable().describe("Bill date or statement date in YYYY-MM-DD format"),
	utilityType: z.string().nullable().describe("Type of utility: electric, gas, water, internet, phone, cable, etc."),
});

const ID_EXTRACTION_PROMPT = `You are a document analysis assistant specialized in extracting information from government-issued identification documents.

Analyze this ID document image and extract all visible information. Be precise and extract exactly what's shown on the document. Use null for any field you cannot determine with confidence.

Common document types include:
- Driver's license
- Passport
- State ID card
- National ID card

For addresses, extract the full address as shown, separating into street, unit (if any), city, state, postal code, and country.`;

const BILL_EXTRACTION_PROMPT = `You are a document analysis assistant specialized in extracting information from utility bills and similar documents.

Analyze this utility bill image and extract all visible information. Be precise and extract exactly what's shown on the document. Use null for any field you cannot determine with confidence.

IMPORTANT: Extract the SERVICE address (where utility is provided), not the billing/mailing address if they differ.

Common utility types include:
- Electric
- Gas
- Water
- Internet
- Phone
- Cable/TV`;

export async function processDocumentWithGPT4o(
	imageBase64: string,
	mimeType: string,
	documentType: DocumentType,
	apiKey: string
): Promise<{ data: ExtractedIdData | ExtractedBillData; rawResponse: string }> {
	if (!apiKey || apiKey === "your-openrouter-api-key-here") {
		throw new Error("OpenRouter API key is not configured. Please set OPENROUTER_API_KEY in .dev.vars");
	}

	// Create OpenAI-compatible client pointing to OpenRouter
	const openrouter = createOpenAI({
		baseURL: "https://openrouter.ai/api/v1",
		apiKey,
		headers: {
			"HTTP-Referer": "http://localhost:3001",
			"X-Title": "Boost Document Verification",
		},
	});

	const isGovernmentId = documentType === "government_id";
	const systemPrompt = isGovernmentId ? ID_EXTRACTION_PROMPT : BILL_EXTRACTION_PROMPT;
	const schema = isGovernmentId ? ExtractedIdDataSchema : ExtractedBillDataSchema;

	console.log(`Processing ${documentType} with AI SDK and OpenRouter...`);

	const result = await generateObject({
		model: openrouter("openai/gpt-4o"),
		schema,
		messages: [
			{
				role: "system",
				content: systemPrompt,
			},
			{
				role: "user",
				content: [
					{
						type: "image",
						image: `data:${mimeType};base64,${imageBase64}`,
					},
					{
						type: "text",
						text: "Please analyze this document and extract the requested information.",
					},
				],
			},
		],
		temperature: 0.1,
		maxTokens: 1500,
	});

	console.log("Document processed successfully");

	return {
		data: result.object as ExtractedIdData | ExtractedBillData,
		rawResponse: "", // Don't return full response to avoid SQLite size limits
	};
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}
