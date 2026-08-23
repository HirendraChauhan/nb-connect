export type VerificationStatus =
	| "pending"
	| "documents_uploaded"
	| "processing"
	| "verified"
	| "rejected"
	| "requires_review";

export type DocumentType = "government_id" | "utility_bill";

export type DocumentStatus =
	| "uploaded"
	| "processing"
	| "processed"
	| "failed";

export interface ExtractedAddress {
	street: string | null;
	unit: string | null;
	city: string | null;
	state: string | null;
	postalCode: string | null;
	country: string | null;
}

export interface ExtractedIdData {
	fullName: string | null;
	dateOfBirth: string | null;
	address: ExtractedAddress | null;
	documentNumber: string | null;
	expiryDate: string | null;
	documentType: string | null;
}

export interface ExtractedBillData {
	accountHolderName: string | null;
	serviceAddress: ExtractedAddress | null;
	billDate: string | null;
	utilityType: string | null;
}

export interface VerificationStatusResponse {
	status: VerificationStatus;
	documents: {
		type: DocumentType;
		status: DocumentStatus;
		uploadedAt: string;
		error?: string;
	}[];
	addressMatchScore: number | null;
	canComplete: boolean;
	rejectionReason: string | null;
}

export interface UploadResponse {
	success: boolean;
	documentId: string;
	status: DocumentStatus;
}

export interface ProcessResponse {
	success: boolean;
	documentId: string;
	extractedData: ExtractedIdData | ExtractedBillData;
	status: DocumentStatus;
}

export interface CompleteResponse {
	success: boolean;
	status: VerificationStatus;
	addressMatchScore: number;
	rejectionReason?: string;
}

export interface AddressMatchResult {
	score: number;
	matchedFields: string[];
	unmatchedFields: string[];
	normalizedAddresses: {
		id: string;
		bill: string;
	};
}
