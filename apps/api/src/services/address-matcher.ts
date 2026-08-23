import type { ExtractedAddress, AddressMatchResult } from "../types/verification";

// Common street suffix abbreviations
const STREET_ABBREVIATIONS: Record<string, string> = {
	street: "st",
	avenue: "ave",
	road: "rd",
	drive: "dr",
	lane: "ln",
	boulevard: "blvd",
	court: "ct",
	circle: "cir",
	place: "pl",
	terrace: "ter",
	way: "way",
	highway: "hwy",
	parkway: "pkwy",
	expressway: "expy",
};

// State abbreviations (US)
const STATE_ABBREVIATIONS: Record<string, string> = {
	alabama: "al",
	alaska: "ak",
	arizona: "az",
	arkansas: "ar",
	california: "ca",
	colorado: "co",
	connecticut: "ct",
	delaware: "de",
	florida: "fl",
	georgia: "ga",
	hawaii: "hi",
	idaho: "id",
	illinois: "il",
	indiana: "in",
	iowa: "ia",
	kansas: "ks",
	kentucky: "ky",
	louisiana: "la",
	maine: "me",
	maryland: "md",
	massachusetts: "ma",
	michigan: "mi",
	minnesota: "mn",
	mississippi: "ms",
	missouri: "mo",
	montana: "mt",
	nebraska: "ne",
	nevada: "nv",
	"new hampshire": "nh",
	"new jersey": "nj",
	"new mexico": "nm",
	"new york": "ny",
	"north carolina": "nc",
	"north dakota": "nd",
	ohio: "oh",
	oklahoma: "ok",
	oregon: "or",
	pennsylvania: "pa",
	"rhode island": "ri",
	"south carolina": "sc",
	"south dakota": "sd",
	tennessee: "tn",
	texas: "tx",
	utah: "ut",
	vermont: "vt",
	virginia: "va",
	washington: "wa",
	"west virginia": "wv",
	wisconsin: "wi",
	wyoming: "wy",
};

function normalizeString(str: string | null | undefined): string {
	if (!str) return "";
	return str
		.toLowerCase()
		.replace(/[.,#\-']/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function normalizeStreet(street: string | null | undefined): string {
	if (!street) return "";

	let normalized = normalizeString(street);

	// Replace street type words with abbreviations
	for (const [full, abbrev] of Object.entries(STREET_ABBREVIATIONS)) {
		const regex = new RegExp(`\\b${full}\\b`, "gi");
		normalized = normalized.replace(regex, abbrev);
	}

	// Normalize common patterns
	normalized = normalized
		.replace(/\bapartment\b/gi, "apt")
		.replace(/\bsuite\b/gi, "ste")
		.replace(/\bunit\b/gi, "unit")
		.replace(/\bnumber\b/gi, "#")
		.replace(/\bno\b/gi, "#");

	return normalized;
}

function normalizeState(state: string | null | undefined): string {
	if (!state) return "";

	const normalized = normalizeString(state);

	// Check if it's a full state name and convert to abbreviation
	if (STATE_ABBREVIATIONS[normalized]) {
		return STATE_ABBREVIATIONS[normalized];
	}

	// Already an abbreviation or unknown
	return normalized;
}

function normalizePostalCode(postalCode: string | null | undefined): string {
	if (!postalCode) return "";

	// Remove all non-alphanumeric characters
	let normalized = postalCode.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

	// For US ZIP codes, take only first 5 digits if longer
	if (/^\d{9}$/.test(normalized)) {
		normalized = normalized.slice(0, 5);
	}

	return normalized;
}

function normalizeFullAddress(address: ExtractedAddress): string {
	const parts = [
		normalizeStreet(address.street),
		normalizeString(address.unit),
		normalizeString(address.city),
		normalizeState(address.state),
		normalizePostalCode(address.postalCode),
	].filter(Boolean);

	return parts.join(" ");
}

function calculateStringSimilarity(s1: string, s2: string): number {
	if (s1 === s2) return 1;
	if (!s1 || !s2) return 0;

	// Levenshtein distance
	const matrix: number[][] = [];

	for (let i = 0; i <= s1.length; i++) {
		matrix[i] = [i];
	}

	for (let j = 0; j <= s2.length; j++) {
		matrix[0][j] = j;
	}

	for (let i = 1; i <= s1.length; i++) {
		for (let j = 1; j <= s2.length; j++) {
			if (s1[i - 1] === s2[j - 1]) {
				matrix[i][j] = matrix[i - 1][j - 1];
			} else {
				matrix[i][j] = Math.min(
					matrix[i - 1][j - 1] + 1, // substitution
					matrix[i][j - 1] + 1, // insertion
					matrix[i - 1][j] + 1 // deletion
				);
			}
		}
	}

	const maxLength = Math.max(s1.length, s2.length);
	return (maxLength - matrix[s1.length][s2.length]) / maxLength;
}

export function compareAddresses(
	idAddress: ExtractedAddress | null,
	billAddress: ExtractedAddress | null
): AddressMatchResult {
	if (!idAddress || !billAddress) {
		return {
			score: 0,
			matchedFields: [],
			unmatchedFields: ["street", "city", "state", "postalCode"],
			normalizedAddresses: {
				id: "",
				bill: "",
			},
		};
	}

	const fields = ["street", "city", "state", "postalCode"] as const;
	const weights: Record<(typeof fields)[number], number> = {
		street: 40,
		city: 25,
		state: 15,
		postalCode: 20,
	};

	const matchedFields: string[] = [];
	const unmatchedFields: string[] = [];
	let score = 0;

	// Normalize values for each field
	const getNormalizedValue = (
		addr: ExtractedAddress,
		field: (typeof fields)[number]
	): string => {
		switch (field) {
			case "street":
				return normalizeStreet(addr.street);
			case "state":
				return normalizeState(addr.state);
			case "postalCode":
				return normalizePostalCode(addr.postalCode);
			default:
				return normalizeString(addr[field]);
		}
	};

	for (const field of fields) {
		const val1 = getNormalizedValue(idAddress, field);
		const val2 = getNormalizedValue(billAddress, field);

		if (val1 && val2) {
			if (val1 === val2) {
				matchedFields.push(field);
				score += weights[field];
			} else {
				// Check for fuzzy match on street
				if (field === "street") {
					const similarity = calculateStringSimilarity(val1, val2);
					if (similarity >= 0.85) {
						matchedFields.push(field);
						score += weights[field] * similarity;
					} else if (similarity >= 0.7) {
						// Partial credit for close matches
						score += weights[field] * 0.5;
						unmatchedFields.push(field);
					} else {
						unmatchedFields.push(field);
					}
				} else {
					unmatchedFields.push(field);
				}
			}
		} else if (val1 || val2) {
			unmatchedFields.push(field);
		}
	}

	return {
		score: Math.min(100, Math.round(score)),
		matchedFields,
		unmatchedFields,
		normalizedAddresses: {
			id: normalizeFullAddress(idAddress),
			bill: normalizeFullAddress(billAddress),
		},
	};
}

export function getMatchVerdict(score: number): {
	status: "verified" | "rejected" | "requires_review";
	reason: string | null;
} {
	if (score >= 80) {
		return { status: "verified", reason: null };
	} else if (score >= 60) {
		return {
			status: "requires_review",
			reason: "Address match score is borderline. Manual review recommended.",
		};
	} else {
		return {
			status: "rejected",
			reason: `Address verification failed. Match score: ${score}%. The addresses on your ID and utility bill do not match sufficiently.`,
		};
	}
}
