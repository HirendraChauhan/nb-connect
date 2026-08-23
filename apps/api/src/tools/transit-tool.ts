/**
 * AI SDK 6 tool definition for transit directions.
 * Uses Google Directions API to get public transit routes.
 */

import { tool } from "ai";
import { z } from "zod";
import {
	getTransitDirections,
	addCityContext,
	parseDepartureTime,
	type TransitDirectionsResult,
} from "../services/google-transit";

// Define the input schema separately to avoid type instantiation depth issues
const transitInputSchema = z.object({
	origin: z
		.string()
		.describe("Starting location - can be an address, intersection, or landmark name"),
	destination: z
		.string()
		.describe("Destination - can be an address, intersection, or landmark name"),
	departureTime: z
		.string()
		.optional()
		.describe(
			'When to depart (e.g., "now", "3pm", "in 30 minutes", "tomorrow 9am"). Defaults to now if not specified.'
		),
});

type TransitInput = z.infer<typeof transitInputSchema>;

/**
 * Execute function for transit directions tool.
 */
async function executeTransitDirections(
	input: TransitInput,
	apiKey: string
): Promise<TransitDirectionsResult> {
	const { origin, destination, departureTime } = input;
	console.log("Transit tool called:", { origin, destination, departureTime });

	// Parse departure time if provided
	const timestamp = departureTime ? parseDepartureTime(departureTime) : undefined;

	// Add Fredericton context if not specified
	const originWithCity = addCityContext(origin);
	const destWithCity = addCityContext(destination);

	console.log("Querying Google Directions:", { originWithCity, destWithCity, timestamp });

	const result = await getTransitDirections(originWithCity, destWithCity, apiKey, timestamp);

	console.log("Transit result:", {
		found: result.found,
		summary: result.summary,
		stepCount: result.steps.length,
	});

	return result;
}

/**
 * Create transit directions tool with the provided API key.
 * @param apiKey - Google Maps API key
 */
export function createTransitDirectionsTool(apiKey: string) {
	return tool({
		description:
			"Get public transit directions from one location to another in Fredericton. Use this when users ask how to get somewhere by bus, transit, or public transportation. Also use when they ask about bus routes, schedules, or how long it takes to get somewhere by bus.",
		inputSchema: transitInputSchema,
		execute: async (input) => executeTransitDirections(input as TransitInput, apiKey),
	});
}
