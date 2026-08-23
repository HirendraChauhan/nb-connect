/**
 * AI SDK 6 tool definition for form filling.
 * Guides users through filling out City of Fredericton forms conversationally.
 */

import { tool } from "ai";
import { z } from "zod";
import type { FormService, FormField, PreFillSuggestion } from "../services/form-service";

// Result types for different actions
interface ListFormsResult {
	action: "list_forms";
	message: string;
	forms: Array<{
		id: string;
		name: string;
		description: string | null;
		category: string | null;
	}>;
}

interface StartFormResult {
	action: "start_form";
	formName: string;
	submissionId: string;
	totalFields: number;
	requiredFields: number;
	filledFields: number;
	currentValues: Record<string, string>;
	nextField: {
		name: string;
		label: string;
		type: string;
		description: string | null;
		required: boolean;
	} | null;
	prefillAvailable: boolean;
	prefillCount: number;
}

interface UpdateFieldResult {
	action: "update_field";
	updated: true;
	fieldName: string;
	fieldValue: string;
	nextField: {
		name: string;
		label: string;
		type: string;
		description: string | null;
		required: boolean;
	} | null;
	remainingFields: number;
	isComplete: boolean;
}

interface GetStatusResult {
	action: "get_status";
	submissionId: string;
	formName: string;
	status: string | null;
	totalFields: number;
	filledFields: number;
	remainingFields: number;
	isComplete: boolean;
	currentValues: Record<string, string>;
}

interface GeneratePdfResult {
	action: "generate_pdf";
	success: boolean;
	pdfKey: string;
	message: string;
}

interface OfferPrefillResult {
	action: "offer_prefill";
	hasPreFillData: boolean;
	suggestions: PreFillSuggestion[];
	message: string;
}

interface ApplyPrefillResult {
	action: "apply_prefill";
	applied: true;
	fieldCount: number;
	appliedFields: string[];
	message: string;
}

interface ErrorResult {
	action: "error";
	error: string;
}

type FormFillResult =
	| ListFormsResult
	| StartFormResult
	| UpdateFieldResult
	| GetStatusResult
	| GeneratePdfResult
	| OfferPrefillResult
	| ApplyPrefillResult
	| ErrorResult;

// Input schema
const formFillInputSchema = z.object({
	action: z
		.enum([
			"list_forms",
			"start_form",
			"update_field",
			"get_status",
			"generate_pdf",
			"offer_prefill",
			"apply_prefill",
		])
		.describe(
			"The action to perform: list_forms (show available forms), start_form (begin filling a form), update_field (set a field value), get_status (check progress), generate_pdf (create completed PDF), offer_prefill (show available profile data), apply_prefill (use profile data)"
		),
	formId: z
		.string()
		.optional()
		.describe("The ID of the form template (required for start_form)"),
	submissionId: z
		.string()
		.optional()
		.describe("The ID of the current submission (required for update_field, get_status, generate_pdf)"),
	fieldName: z
		.string()
		.optional()
		.describe("The field name being updated (required for update_field)"),
	fieldValue: z
		.string()
		.optional()
		.describe("The value to set for the field (required for update_field)"),
});

type FormFillInput = z.infer<typeof formFillInputSchema>;

// Helper to format field for response
function formatFieldForResponse(field: FormField | null) {
	if (!field) return null;
	return {
		name: field.fieldName,
		label: field.fieldLabel,
		type: field.fieldType,
		description: field.description,
		required: field.isRequired === 1,
	};
}

/**
 * Execute function for form fill tool.
 */
async function executeFormFill(
	input: FormFillInput,
	formService: FormService,
	userId: string
): Promise<FormFillResult> {
	const { action, formId, submissionId, fieldName, fieldValue } = input;
	console.log("Form fill tool called:", { action, formId, submissionId, fieldName });

	try {
		switch (action) {
			case "list_forms": {
				const forms = await formService.listForms();
				return {
					action: "list_forms",
					message: `Found ${forms.length} available forms`,
					forms: forms.map((f) => ({
						id: f.id,
						name: f.name,
						description: f.description,
						category: f.category,
					})),
				};
			}

			case "start_form": {
				if (!formId) {
					return { action: "error", error: "formId is required for start_form" };
				}

				const form = await formService.getFormWithFields(formId);
				if (!form) {
					return { action: "error", error: "Form not found" };
				}

				const submission = await formService.getOrCreateSubmission(userId, formId);
				const currentValues = JSON.parse(submission.fieldValues) as Record<string, string>;
				const filledCount = Object.keys(currentValues).filter((k) => currentValues[k]).length;
				const requiredCount = form.fields.filter((f) => f.isRequired === 1).length;
				const nextField = formService.getNextEmptyField(form.fields, currentValues);

				// Check for prefill data
				const prefillSuggestions = await formService.getPreFillSuggestions(userId, formId);

				return {
					action: "start_form",
					formName: form.name,
					submissionId: submission.id,
					totalFields: form.fields.length,
					requiredFields: requiredCount,
					filledFields: filledCount,
					currentValues,
					nextField: formatFieldForResponse(nextField),
					prefillAvailable: prefillSuggestions.length > 0,
					prefillCount: prefillSuggestions.length,
				};
			}

			case "update_field": {
				if (!submissionId) {
					return { action: "error", error: "submissionId is required for update_field" };
				}
				if (!fieldName) {
					return { action: "error", error: "fieldName is required for update_field" };
				}
				if (fieldValue === undefined) {
					return { action: "error", error: "fieldValue is required for update_field" };
				}

				await formService.updateSubmission(submissionId, { [fieldName]: fieldValue });

				// Get updated status
				const submission = await formService.getSubmission(submissionId);
				if (!submission) {
					return { action: "error", error: "Submission not found" };
				}

				const form = await formService.getFormWithFields(submission.templateId);
				if (!form) {
					return { action: "error", error: "Form not found" };
				}

				const currentValues = JSON.parse(submission.fieldValues) as Record<string, string>;
				const nextField = formService.getNextEmptyField(form.fields, currentValues);
				const remainingFields = form.fields.filter((f) => !currentValues[f.fieldName]).length;

				return {
					action: "update_field",
					updated: true,
					fieldName,
					fieldValue,
					nextField: formatFieldForResponse(nextField),
					remainingFields,
					isComplete: remainingFields === 0,
				};
			}

			case "get_status": {
				if (!submissionId) {
					return { action: "error", error: "submissionId is required for get_status" };
				}

				const submission = await formService.getSubmission(submissionId);
				if (!submission) {
					return { action: "error", error: "Submission not found" };
				}

				const form = await formService.getFormWithFields(submission.templateId);
				if (!form) {
					return { action: "error", error: "Form not found" };
				}

				const currentValues = JSON.parse(submission.fieldValues) as Record<string, string>;
				const filledCount = Object.keys(currentValues).filter((k) => currentValues[k]).length;
				const remainingFields = form.fields.length - filledCount;

				return {
					action: "get_status",
					submissionId,
					formName: form.name,
					status: submission.status,
					totalFields: form.fields.length,
					filledFields: filledCount,
					remainingFields,
					isComplete: remainingFields === 0,
					currentValues,
				};
			}

			case "generate_pdf": {
				if (!submissionId) {
					return { action: "error", error: "submissionId is required for generate_pdf" };
				}

				const pdfKey = await formService.generateCompletedPdf(submissionId);

				return {
					action: "generate_pdf",
					success: true,
					pdfKey,
					message: "Your completed form is ready to download.",
				};
			}

			case "offer_prefill": {
				if (!formId) {
					return { action: "error", error: "formId is required for offer_prefill" };
				}

				const suggestions = await formService.getPreFillSuggestions(userId, formId);

				return {
					action: "offer_prefill",
					hasPreFillData: suggestions.length > 0,
					suggestions,
					message: suggestions.length > 0
						? `I found ${suggestions.length} fields that can be pre-filled from your profile.`
						: "No profile data available for pre-filling.",
				};
			}

			case "apply_prefill": {
				if (!submissionId || !formId) {
					return { action: "error", error: "submissionId and formId are required for apply_prefill" };
				}

				const suggestions = await formService.getPreFillSuggestions(userId, formId);
				if (suggestions.length === 0) {
					return {
						action: "apply_prefill",
						applied: true,
						fieldCount: 0,
						appliedFields: [],
						message: "No profile data to apply.",
					};
				}

				// Apply all suggestions
				const fieldValues: Record<string, string> = {};
				for (const suggestion of suggestions) {
					fieldValues[suggestion.fieldName] = suggestion.value;
				}
				await formService.updateSubmission(submissionId, fieldValues);

				return {
					action: "apply_prefill",
					applied: true,
					fieldCount: suggestions.length,
					appliedFields: suggestions.map((s) => s.fieldName),
					message: `Pre-filled ${suggestions.length} fields from your profile.`,
				};
			}

			default:
				return { action: "error", error: `Unknown action: ${action}` };
		}
	} catch (error) {
		console.error("Form fill tool error:", error);
		return {
			action: "error",
			error: error instanceof Error ? error.message : "An error occurred",
		};
	}
}

/**
 * Create form fill tool with the provided form service and user ID.
 * @param formService - The form service instance
 * @param userId - The authenticated user's ID
 */
export function createFormFillTool(formService: FormService, userId: string) {
	return tool({
		description: `Help users fill out City of Fredericton forms and applications. Use this tool when users want to:
- Fill out a form, application, or permit
- Apply for city services (permits, licenses, etc.)
- Complete municipal paperwork

Guide users through the form fields conversationally, one at a time. Always offer to use their profile data to pre-fill fields when available.

Actions:
- list_forms: Show available forms
- start_form: Begin filling a specific form
- offer_prefill: Check for profile data that can pre-fill fields
- apply_prefill: Apply profile data to form fields
- update_field: Set a value for a specific field
- get_status: Check form progress
- generate_pdf: Create the completed PDF when all fields are filled`,
		inputSchema: formFillInputSchema,
		execute: async (input) =>
			executeFormFill(input as FormFillInput, formService, userId),
	});
}
