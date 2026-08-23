import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

// For coordinate-based overlay (flat PDFs)
export interface FieldOverlay {
	value: string;
	pageNumber: number; // 1-indexed
	x: number;
	y: number;
	fontSize?: number;
	fieldType: "text" | "date" | "checkbox";
}

// For fillable PDFs (AcroForms)
export interface FormFieldValue {
	pdfFieldName: string;
	value: string;
	fieldType: "text" | "date" | "checkbox";
}

/**
 * Generates a filled PDF by filling interactive form fields.
 * Works with fillable PDFs (AcroForms) by setting field values directly.
 */
export async function fillPdfFormFields(
	sourcePdfBytes: ArrayBuffer,
	fields: FormFieldValue[]
): Promise<Uint8Array> {
	const pdfDoc = await PDFDocument.load(sourcePdfBytes);
	const form = pdfDoc.getForm();

	for (const field of fields) {
		// Skip empty values
		if (!field.value || field.value.trim() === "") {
			continue;
		}

		try {
			if (field.fieldType === "checkbox") {
				const checkbox = form.getCheckBox(field.pdfFieldName);
				if (field.value === "true" || field.value.toLowerCase() === "yes") {
					checkbox.check();
				} else {
					checkbox.uncheck();
				}
			} else {
				// Text and date fields
				const textField = form.getTextField(field.pdfFieldName);
				textField.setText(field.value);
			}
		} catch (e) {
			console.warn(`Failed to fill field "${field.pdfFieldName}":`, e);
		}
	}

	// Flatten the form so fields are no longer editable (optional)
	// form.flatten();

	return pdfDoc.save();
}

/**
 * Generates a filled PDF by overlaying text on a source PDF.
 * Works with static PDFs (non-interactive forms) by drawing text at specified coordinates.
 */
export async function generateFilledPdf(
	sourcePdfBytes: ArrayBuffer,
	fields: FieldOverlay[]
): Promise<Uint8Array> {
	const pdfDoc = await PDFDocument.load(sourcePdfBytes);
	const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
	const pages = pdfDoc.getPages();

	for (const field of fields) {
		// Skip empty values
		if (!field.value || field.value.trim() === "") {
			continue;
		}

		const pageIndex = field.pageNumber - 1; // Convert to 0-indexed
		const page = pages[pageIndex];

		if (!page) {
			console.warn(`Page ${field.pageNumber} not found in PDF, skipping field`);
			continue;
		}

		const fontSize = field.fontSize || 12;

		if (field.fieldType === "checkbox") {
			// Draw X for checked boxes (checkmark not available in standard fonts)
			if (field.value === "true" || field.value.toLowerCase() === "yes") {
				page.drawText("X", {
					x: field.x,
					y: field.y,
					size: fontSize,
					font,
					color: rgb(0, 0, 0),
				});
			}
		} else {
			// Draw text (for text and date fields)
			page.drawText(field.value, {
				x: field.x,
				y: field.y,
				size: fontSize,
				font,
				color: rgb(0, 0, 0),
			});
		}
	}

	return pdfDoc.save();
}

/**
 * Check if a PDF has fillable form fields.
 */
export async function hasFillableFields(pdfBytes: ArrayBuffer): Promise<boolean> {
	const pdfDoc = await PDFDocument.load(pdfBytes);
	const form = pdfDoc.getForm();
	return form.getFields().length > 0;
}

/**
 * Format a date string for display on PDF.
 * Input: YYYY-MM-DD or other formats
 * Output: More readable format like "January 15, 2025"
 */
export function formatDateForPdf(dateString: string): string {
	try {
		const date = new Date(dateString);
		if (Number.isNaN(date.getTime())) {
			return dateString; // Return as-is if invalid
		}
		return date.toLocaleDateString("en-CA", {
			year: "numeric",
			month: "long",
			day: "numeric",
		});
	} catch {
		return dateString;
	}
}

/**
 * Get page count from a PDF.
 */
export async function getPdfPageCount(pdfBytes: ArrayBuffer): Promise<number> {
	const pdfDoc = await PDFDocument.load(pdfBytes);
	return pdfDoc.getPageCount();
}

/**
 * Get page dimensions from a PDF.
 */
export async function getPdfPageDimensions(
	pdfBytes: ArrayBuffer,
	pageNumber: number
): Promise<{ width: number; height: number } | null> {
	const pdfDoc = await PDFDocument.load(pdfBytes);
	const pages = pdfDoc.getPages();
	const page = pages[pageNumber - 1];

	if (!page) {
		return null;
	}

	const { width, height } = page.getSize();
	return { width, height };
}
