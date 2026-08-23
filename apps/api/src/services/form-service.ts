import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";
import { eq, and } from "drizzle-orm";
import * as schema from "../db/schema";
import { generateFilledPdf, fillPdfFormFields, type FieldOverlay, type FormFieldValue } from "./pdf-generator";

// Types for form data
export interface FormTemplate {
	id: string;
	name: string;
	description: string | null;
	category: string | null;
	sourcePdfKey: string;
	sourcePdfUrl: string;
	isActive: number | null;
	createdAt: Date;
	updatedAt: Date;
}

export interface FormField {
	id: string;
	templateId: string;
	fieldName: string;
	fieldLabel: string;
	fieldType: string;
	description: string | null;
	validationRules: string | null;
	// For fillable PDFs
	pdfFieldName: string | null;
	// For flat PDFs (coordinate overlay)
	pageNumber: number | null;
	xPosition: number | null;
	yPosition: number | null;
	width: number | null;
	height: number | null;
	fontSize: number | null;
	profileField: string | null;
	displayOrder: number;
	isRequired: number | null;
	createdAt: Date;
}

export interface FormWithFields extends FormTemplate {
	fields: FormField[];
}

export interface FormSubmission {
	id: string;
	userId: string;
	templateId: string;
	status: string | null;
	fieldValues: string;
	completedPdfKey: string | null;
	createdAt: Date;
	updatedAt: Date;
}

export interface PreFillSuggestion {
	fieldName: string;
	value: string;
	source: string; // e.g., "your profile"
}

function generateId(): string {
	return crypto.randomUUID();
}

export class FormService {
	private db: ReturnType<typeof drizzle<typeof schema>>;
	private r2: R2Bucket;

	constructor(d1: D1Database, r2: R2Bucket) {
		this.db = drizzle(d1, { schema });
		this.r2 = r2;
	}

	/**
	 * List all active form templates, optionally filtered by category.
	 */
	async listForms(category?: string): Promise<FormTemplate[]> {
		const query = this.db.query.formTemplates.findMany({
			where: category
				? and(
						eq(schema.formTemplates.category, category),
						eq(schema.formTemplates.isActive, 1)
				  )
				: eq(schema.formTemplates.isActive, 1),
			orderBy: (templates, { asc }) => [asc(templates.name)],
		});

		return query as unknown as Promise<FormTemplate[]>;
	}

	/**
	 * Get a form template with all its field definitions.
	 */
	async getFormWithFields(templateId: string): Promise<FormWithFields | null> {
		const template = await this.db.query.formTemplates.findFirst({
			where: eq(schema.formTemplates.id, templateId),
			with: {
				fields: {
					orderBy: (fields, { asc }) => [asc(fields.displayOrder)],
				},
			},
		});

		return template as unknown as FormWithFields | null;
	}

	/**
	 * Get or create a form submission for a user.
	 */
	async getOrCreateSubmission(
		userId: string,
		templateId: string
	): Promise<FormSubmission> {
		// Check for existing in-progress submission
		const existing = await this.db.query.formSubmissions.findFirst({
			where: and(
				eq(schema.formSubmissions.userId, userId),
				eq(schema.formSubmissions.templateId, templateId),
				eq(schema.formSubmissions.status, "in_progress")
			),
		});

		if (existing) {
			return existing as unknown as FormSubmission;
		}

		// Create new submission
		const id = generateId();
		await this.db.insert(schema.formSubmissions).values({
			id,
			userId,
			templateId,
			status: "in_progress",
			fieldValues: "{}",
		});

		const created = await this.db.query.formSubmissions.findFirst({
			where: eq(schema.formSubmissions.id, id),
		});

		return created as unknown as FormSubmission;
	}

	/**
	 * Get a specific submission by ID.
	 */
	async getSubmission(submissionId: string): Promise<FormSubmission | null> {
		const submission = await this.db.query.formSubmissions.findFirst({
			where: eq(schema.formSubmissions.id, submissionId),
		});

		return submission as unknown as FormSubmission | null;
	}

	/**
	 * Update field values in a submission.
	 */
	async updateSubmission(
		submissionId: string,
		fieldValues: Record<string, string>
	): Promise<void> {
		// Get current values
		const submission = await this.getSubmission(submissionId);
		if (!submission) {
			throw new Error("Submission not found");
		}

		const currentValues = JSON.parse(submission.fieldValues) as Record<string, string>;
		const updatedValues = { ...currentValues, ...fieldValues };

		await this.db
			.update(schema.formSubmissions)
			.set({
				fieldValues: JSON.stringify(updatedValues),
				updatedAt: new Date(),
			})
			.where(eq(schema.formSubmissions.id, submissionId));
	}

	/**
	 * Generate a completed PDF for a submission.
	 * Returns the R2 key for the generated PDF.
	 * Supports both fillable PDFs (using pdfFieldName) and flat PDFs (using coordinates).
	 */
	async generateCompletedPdf(submissionId: string): Promise<string> {
		// Get submission with template and fields
		const submission = await this.getSubmission(submissionId);
		if (!submission) {
			throw new Error("Submission not found");
		}

		const form = await this.getFormWithFields(submission.templateId);
		if (!form) {
			throw new Error("Form template not found");
		}

		// Fetch source PDF from R2
		const sourcePdf = await this.r2.get(form.sourcePdfKey);
		if (!sourcePdf) {
			throw new Error("Source PDF not found in storage");
		}

		const sourcePdfBytes = await sourcePdf.arrayBuffer();
		const fieldValues = JSON.parse(submission.fieldValues) as Record<string, string>;

		// Check if this is a fillable PDF (has pdfFieldName values)
		const hasFillableFields = form.fields.some((f) => f.pdfFieldName);

		let filledPdfBytes: Uint8Array;

		if (hasFillableFields) {
			// Use form field filling for fillable PDFs
			const formFieldValues: FormFieldValue[] = form.fields
				.filter((field) => field.pdfFieldName && fieldValues[field.fieldName])
				.map((field) => ({
					pdfFieldName: field.pdfFieldName as string,
					value: fieldValues[field.fieldName],
					fieldType: field.fieldType as "text" | "date" | "checkbox",
				}));

			filledPdfBytes = await fillPdfFormFields(sourcePdfBytes, formFieldValues);
		} else {
			// Use coordinate overlay for flat PDFs
			const overlays: FieldOverlay[] = form.fields
				.filter((field) => field.pageNumber && field.xPosition != null && fieldValues[field.fieldName])
				.map((field) => ({
					value: fieldValues[field.fieldName],
					pageNumber: field.pageNumber as number,
					x: field.xPosition as number,
					y: field.yPosition as number,
					fontSize: field.fontSize || 12,
					fieldType: field.fieldType as "text" | "date" | "checkbox",
				}));

			filledPdfBytes = await generateFilledPdf(sourcePdfBytes, overlays);
		}

		// Store in R2
		const pdfKey = `forms/completed/${submissionId}/${generateId()}.pdf`;
		await this.r2.put(pdfKey, filledPdfBytes, {
			httpMetadata: { contentType: "application/pdf" },
		});

		// Update submission with completed PDF key
		await this.db
			.update(schema.formSubmissions)
			.set({
				status: "completed",
				completedPdfKey: pdfKey,
				updatedAt: new Date(),
			})
			.where(eq(schema.formSubmissions.id, submissionId));

		return pdfKey;
	}

	/**
	 * Get pre-fill suggestions from user profile data.
	 */
	async getPreFillSuggestions(
		userId: string,
		templateId: string
	): Promise<PreFillSuggestion[]> {
		// Get user profile
		const profile = await this.db.query.userProfile.findFirst({
			where: eq(schema.userProfile.userId, userId),
		});

		if (!profile) {
			return [];
		}

		// Get form fields that have profile mappings
		const form = await this.getFormWithFields(templateId);
		if (!form) {
			return [];
		}

		const suggestions: PreFillSuggestion[] = [];

		// Map profile fields to form fields
		const profileFieldMap: Record<string, string | null> = {
			name: [profile.firstName, profile.middleName, profile.lastName]
				.filter(Boolean)
				.join(" ") || null,
			first_name: profile.firstName,
			last_name: profile.lastName,
			address: [
				profile.addressStreet,
				profile.addressUnit ? `Unit ${profile.addressUnit}` : null,
				profile.addressCity,
				profile.addressState,
				profile.addressPostalCode,
			]
				.filter(Boolean)
				.join(", ") || null,
			address_street: profile.addressStreet,
			address_city: profile.addressCity,
			address_state: profile.addressState,
			address_postal_code: profile.addressPostalCode,
			date_of_birth: profile.dateOfBirth,
		};

		for (const field of form.fields) {
			if (field.profileField && profileFieldMap[field.profileField]) {
				const value = profileFieldMap[field.profileField];
				if (value) {
					suggestions.push({
						fieldName: field.fieldName,
						value,
						source: "your profile",
					});
				}
			}
		}

		return suggestions;
	}

	/**
	 * Get user's form submissions.
	 */
	async getUserSubmissions(
		userId: string,
		status?: string
	): Promise<FormSubmission[]> {
		const submissions = await this.db.query.formSubmissions.findMany({
			where: status
				? and(
						eq(schema.formSubmissions.userId, userId),
						eq(schema.formSubmissions.status, status)
				  )
				: eq(schema.formSubmissions.userId, userId),
			orderBy: (subs, { desc }) => [desc(subs.updatedAt)],
		});

		return submissions as unknown as FormSubmission[];
	}

	/**
	 * Get the next empty required field in a form.
	 */
	getNextEmptyField(
		fields: FormField[],
		fieldValues: Record<string, string>
	): FormField | null {
		// Sort by display order and find first empty required field
		const sortedFields = [...fields].sort(
			(a, b) => a.displayOrder - b.displayOrder
		);

		for (const field of sortedFields) {
			if (field.isRequired && !fieldValues[field.fieldName]) {
				return field;
			}
		}

		// If all required fields filled, return first empty optional field
		for (const field of sortedFields) {
			if (!fieldValues[field.fieldName]) {
				return field;
			}
		}

		return null; // All fields filled
	}

	/**
	 * Get a signed URL for downloading a completed PDF.
	 * Note: For now, we return the R2 key and generate URL on the frontend.
	 */
	async getCompletedPdfUrl(submissionId: string): Promise<string | null> {
		const submission = await this.getSubmission(submissionId);
		if (!submission?.completedPdfKey) {
			return null;
		}

		// For now, return the key - in production, you'd generate a signed URL
		return submission.completedPdfKey;
	}
}
