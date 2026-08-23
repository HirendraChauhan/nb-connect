/**
 * Google Directions API service for transit directions.
 * Returns structured transit directions optimized for voice and chat responses.
 */

export interface TransitStep {
	mode: "WALKING" | "TRANSIT";
	instruction: string;
	duration: string;
	distance?: string;
	transitDetails?: {
		line: string;
		vehicle: string;
		departureStop: string;
		arrivalStop: string;
		numStops: number;
		headsign: string;
	};
}

export interface TransitDirectionsResult {
	found: boolean;
	summary: string;
	duration: string;
	departureTime: string;
	arrivalTime: string;
	steps: TransitStep[];
	warnings?: string[];
	transitAvailableLater?: boolean; // True if no transit now but buses run during daytime
}

interface GoogleDirectionsResponse {
	status: string;
	error_message?: string;
	routes: Array<{
		summary: string;
		warnings: string[];
		legs: Array<{
			departure_time: { text: string; value: number };
			arrival_time: { text: string; value: number };
			duration: { text: string; value: number };
			distance: { text: string; value: number };
			steps: Array<{
				travel_mode: string;
				html_instructions: string;
				duration: { text: string; value: number };
				distance: { text: string; value: number };
				transit_details?: {
					line: {
						short_name: string;
						name: string;
						vehicle: { type: string; name: string };
					};
					departure_stop: { name: string };
					arrival_stop: { name: string };
					num_stops: number;
					headsign: string;
				};
			}>;
		}>;
	}>;
}

/**
 * Get transit directions from Google Directions API.
 */
export async function getTransitDirections(
	origin: string,
	destination: string,
	apiKey: string,
	departureTime?: number
): Promise<TransitDirectionsResult> {
	try {
		console.log("getTransitDirections starting...");
		const params = new URLSearchParams({
			origin,
			destination,
			mode: "transit",
			key: apiKey,
			departure_time: departureTime ? String(departureTime) : "now",
		});

		const url = `https://maps.googleapis.com/maps/api/directions/json?${params.toString()}`;
		console.log("Fetching:", url.replace(apiKey, "***"));

		const response = await fetch(url);
		console.log("Fetch response status:", response.status);

		if (!response.ok) {
			console.error("Google Directions API HTTP error:", response.status);
			return {
				found: false,
				summary: "Unable to get transit directions at this time.",
				duration: "",
				departureTime: "",
				arrivalTime: "",
				steps: [],
			};
		}

		const data = (await response.json()) as GoogleDirectionsResponse;
		console.log("Google API status:", data.status);

		if (data.status !== "OK") {
			console.error("Google Directions API error:", data.status, data.error_message);

			let summary = "Unable to find transit directions.";
			if (data.status === "ZERO_RESULTS") {
				summary = "No transit routes found between those locations. You may need to walk or take a different mode of transportation.";
			} else if (data.status === "NOT_FOUND") {
				summary = "One or both locations could not be found. Please try more specific addresses.";
			}

			return {
				found: false,
				summary,
				duration: "",
				departureTime: "",
				arrivalTime: "",
				steps: [],
			};
		}

		const route = data.routes[0];
		const leg = route.legs[0];

		// Convert steps to our format
		const steps: TransitStep[] = leg.steps.map((step) => {
			// Strip HTML tags from instructions
			const instruction = step.html_instructions.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

			if (step.travel_mode === "TRANSIT" && step.transit_details) {
				const td = step.transit_details;
				return {
					mode: "TRANSIT" as const,
					instruction: `Take ${td.line.vehicle.name} ${td.line.short_name || td.line.name} toward ${td.headsign}`,
					duration: step.duration.text,
					transitDetails: {
						line: td.line.short_name || td.line.name,
						vehicle: td.line.vehicle.name,
						departureStop: td.departure_stop.name,
						arrivalStop: td.arrival_stop.name,
						numStops: td.num_stops,
						headsign: td.headsign,
					},
				};
			}

			return {
				mode: "WALKING" as const,
				instruction,
				duration: step.duration.text,
				distance: step.distance.text,
			};
		});

		// Build summary
		const transitSteps = steps.filter((s) => s.mode === "TRANSIT");
		let summary: string;
		let noTransitNow = false;

		if (transitSteps.length === 0) {
			// No transit available - check if it's because service isn't running now
			// by testing with tomorrow 9 AM
			const tomorrow9am = new Date();
			tomorrow9am.setDate(tomorrow9am.getDate() + 1);
			tomorrow9am.setHours(9, 0, 0, 0);
			const futureTimestamp = Math.floor(tomorrow9am.getTime() / 1000);

			// Only do the follow-up check if we were querying for "now" or recent time
			if (!departureTime || departureTime < Date.now() / 1000 + 3600) {
				const futureParams = new URLSearchParams({
					origin,
					destination,
					mode: "transit",
					key: apiKey,
					departure_time: String(futureTimestamp),
				});
				const futureUrl = `https://maps.googleapis.com/maps/api/directions/json?${futureParams.toString()}`;
				const futureResponse = await fetch(futureUrl);
				if (futureResponse.ok) {
					const futureData = (await futureResponse.json()) as GoogleDirectionsResponse;
					if (futureData.status === "OK" && futureData.routes[0]?.legs[0]?.steps) {
						const futureHasTransit = futureData.routes[0].legs[0].steps.some(
							(s) => s.travel_mode === "TRANSIT"
						);
						if (futureHasTransit) {
							noTransitNow = true;
							summary = "No transit service running at this hour. Buses operate during daytime hours";
						}
					}
				}
			}

			if (!noTransitNow) {
				summary = "Walk the entire route (no bus route available)";
			}
		} else if (transitSteps.length === 1 && transitSteps[0].transitDetails) {
			const td = transitSteps[0].transitDetails;
			summary = `Take the ${td.line} ${td.vehicle.toLowerCase()}`;
		} else {
			const lines = transitSteps
				.map((s) => s.transitDetails?.line)
				.filter(Boolean)
				.join(" then ");
			summary = `Take ${lines}`;
		}

		console.log("Transit directions found:", { summary, stepCount: steps.length, noTransitNow });

		return {
			found: true,
			summary,
			duration: leg.duration.text,
			departureTime: leg.departure_time?.text || "",
			arrivalTime: leg.arrival_time?.text || "",
			steps,
			warnings: route.warnings.length > 0 ? route.warnings : undefined,
			transitAvailableLater: noTransitNow || undefined,
		};
	} catch (error) {
		console.error("getTransitDirections error:", error);
		return {
			found: false,
			summary: "Unable to get transit directions at this time.",
			duration: "",
			departureTime: "",
			arrivalTime: "",
			steps: [],
		};
	}
}

/**
 * Add Fredericton, NB context to location if not already specified.
 */
export function addCityContext(location: string): string {
	const lowerLocation = location.toLowerCase();

	// Check if already has Fredericton or NB context
	if (
		lowerLocation.includes("fredericton") ||
		lowerLocation.includes(", nb") ||
		lowerLocation.includes("new brunswick")
	) {
		return location;
	}

	// Check if it looks like a full address (has numbers or common street suffixes)
	const hasAddressPattern = /\d|street|st\b|avenue|ave\b|road|rd\b|drive|dr\b|boulevard|blvd/i.test(location);
	if (hasAddressPattern) {
		return `${location}, Fredericton, NB`;
	}

	// Likely a landmark or place name
	return `${location}, Fredericton, NB, Canada`;
}

/**
 * Parse natural language departure time to Unix timestamp.
 * Returns undefined if parsing fails.
 */
export function parseDepartureTime(timeStr: string): number | undefined {
	const now = new Date();
	const lowerTime = timeStr.toLowerCase().trim();

	// Handle "now"
	if (lowerTime === "now" || lowerTime === "") {
		return Math.floor(now.getTime() / 1000);
	}

	// Handle relative times like "in 30 minutes", "in 1 hour"
	const relativeMatch = lowerTime.match(/^in\s+(\d+)\s+(minute|minutes|min|hour|hours|hr)s?$/i);
	if (relativeMatch) {
		const amount = Number.parseInt(relativeMatch[1], 10);
		const unit = relativeMatch[2].toLowerCase();
		const ms = unit.startsWith("hour") || unit === "hr" ? amount * 60 * 60 * 1000 : amount * 60 * 1000;
		return Math.floor((now.getTime() + ms) / 1000);
	}

	// Handle time like "3pm", "3:30pm", "15:30"
	const timeMatch = lowerTime.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
	if (timeMatch) {
		let hours = Number.parseInt(timeMatch[1], 10);
		const minutes = timeMatch[2] ? Number.parseInt(timeMatch[2], 10) : 0;
		const period = timeMatch[3]?.toLowerCase();

		if (period === "pm" && hours < 12) hours += 12;
		if (period === "am" && hours === 12) hours = 0;

		const targetTime = new Date(now);
		targetTime.setHours(hours, minutes, 0, 0);

		// If time is in the past, assume tomorrow
		if (targetTime.getTime() < now.getTime()) {
			targetTime.setDate(targetTime.getDate() + 1);
		}

		return Math.floor(targetTime.getTime() / 1000);
	}

	// Handle "tomorrow" prefix
	if (lowerTime.startsWith("tomorrow")) {
		const restOfTime = lowerTime.replace(/^tomorrow\s*/, "");
		if (restOfTime) {
			const tomorrow = new Date(now);
			tomorrow.setDate(tomorrow.getDate() + 1);

			const parsedTime = parseDepartureTime(restOfTime);
			if (parsedTime) {
				const timeFromParsed = new Date(parsedTime * 1000);
				tomorrow.setHours(timeFromParsed.getHours(), timeFromParsed.getMinutes(), 0, 0);
				return Math.floor(tomorrow.getTime() / 1000);
			}
		}
		// Just "tomorrow" means tomorrow morning (8am)
		const tomorrow = new Date(now);
		tomorrow.setDate(tomorrow.getDate() + 1);
		tomorrow.setHours(8, 0, 0, 0);
		return Math.floor(tomorrow.getTime() / 1000);
	}

	// Fallback: return undefined (will use "now")
	console.log("Could not parse departure time:", timeStr);
	return undefined;
}
