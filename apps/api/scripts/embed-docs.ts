/**
 * Embedding Script for Fredericton Documents
 *
 * This script processes markdown files and generates embeddings for Cloudflare Vectorize.
 *
 * Usage:
 * 1. Set OPENROUTER_API_KEY environment variable
 * 2. Run: npx tsx scripts/embed-docs.ts
 * 3. Insert vectors: npx wrangler vectorize insert fredericton-docs --file=./vectors.ndjson
 */

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DOCS_DIR = "/Users/bd/workspace/boost/scraped/markdown_pages";
const OUTPUT_FILE = "./vectors.ndjson";
const EMBEDDING_MODEL = "openai/text-embedding-3-small";
const BATCH_SIZE = 50; // OpenRouter rate limiting consideration
const DELAY_MS = 100; // Delay between batches

interface DocMetadata {
	id: string;
	title: string;
	date: string;
	language: "en" | "fr";
	sourceUrl: string;
	breadcrumb: string;
	content: string; // First ~2000 chars of document content for RAG context
}

interface VectorRecord {
	id: string;
	values: number[];
	metadata: DocMetadata;
}

// Parse filename: 00002_about-fredericton_calendar-events_2023-07-12_en.md
function parseFilename(filename: string): Omit<DocMetadata, "sourceUrl"> {
	const withoutExt = filename.replace(".md", "");
	const parts = withoutExt.split("_");

	const id = parts[0];
	const language = parts[parts.length - 1] as "en" | "fr";
	const date = parts[parts.length - 2]; // YYYY-MM-DD format
	const breadcrumb = parts.slice(1, -2).join(" > ");

	// Title is the last meaningful segment before date
	const titlePart = parts[parts.length - 3] || parts.slice(1, -2).pop() || "";
	const title = titlePart.replace(/-/g, " ");

	return { id, title, date, language, breadcrumb };
}

// Extract source URL from YAML frontmatter
function extractSourceUrl(content: string): string {
	const match = content.match(/^---\s*\n[\s\S]*?source:\s*(.+?)\s*\n[\s\S]*?---/);
	return match?.[1] || "";
}

// Remove YAML frontmatter from content
function removeYamlFrontmatter(content: string): string {
	return content.replace(/^---[\s\S]*?---\n*/, "").trim();
}

// Generate embedding via OpenRouter
async function generateEmbedding(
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
			model: EMBEDDING_MODEL,
			input: text,
		}),
	});

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`OpenRouter API error: ${response.status} - ${error}`);
	}

	const data = (await response.json()) as {
		data: Array<{ embedding: number[] }>;
	};
	return data.data[0].embedding;
}

// Truncate text to max tokens (rough estimate: 4 chars per token)
function truncateText(text: string, maxTokens: number = 8000): string {
	const maxChars = maxTokens * 4;
	if (text.length <= maxChars) return text;
	return text.slice(0, maxChars);
}

async function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
	const apiKey = process.env.OPENROUTER_API_KEY;
	if (!apiKey) {
		console.error("Error: OPENROUTER_API_KEY environment variable is required");
		process.exit(1);
	}

	console.log(`Reading files from ${DOCS_DIR}...`);
	const files = await readdir(DOCS_DIR);
	const mdFiles = files.filter((f) => f.endsWith(".md"));
	console.log(`Found ${mdFiles.length} markdown files`);

	const vectors: VectorRecord[] = [];
	let processed = 0;
	let skipped = 0;
	let errors = 0;

	for (let i = 0; i < mdFiles.length; i += BATCH_SIZE) {
		const batch = mdFiles.slice(i, i + BATCH_SIZE);

		for (const file of batch) {
			try {
				const content = await readFile(join(DOCS_DIR, file), "utf-8");
				const metadata = parseFilename(file);
				const sourceUrl = extractSourceUrl(content);

				// Remove frontmatter for embedding
				const textContent = removeYamlFrontmatter(content);

				// Skip very short documents
				if (textContent.length < 50) {
					skipped++;
					continue;
				}

				// Truncate if too long
				const truncatedText = truncateText(textContent);

				// Generate embedding
				const embedding = await generateEmbedding(truncatedText, apiKey);

				// Truncate content for metadata (Vectorize has ~10KB limit per vector)
				const contentSnippet = textContent.slice(0, 2000);

				vectors.push({
					id: `${metadata.id}_${metadata.language}`,
					values: embedding,
					metadata: {
						...metadata,
						sourceUrl,
						content: contentSnippet,
					},
				});

				processed++;

				if (processed % 100 === 0) {
					console.log(`Processed ${processed}/${mdFiles.length} files...`);
				}
			} catch (error) {
				errors++;
				console.error(`Error processing ${file}:`, error);
			}
		}

		// Rate limiting delay between batches
		if (i + BATCH_SIZE < mdFiles.length) {
			await sleep(DELAY_MS);
		}
	}

	console.log(`\nProcessing complete:`);
	console.log(`  - Processed: ${processed}`);
	console.log(`  - Skipped (too short): ${skipped}`);
	console.log(`  - Errors: ${errors}`);

	// Write vectors to NDJSON file
	console.log(`\nWriting vectors to ${OUTPUT_FILE}...`);
	const ndjson = vectors.map((v) => JSON.stringify(v)).join("\n");
	await writeFile(OUTPUT_FILE, ndjson);

	console.log(`\nDone! To insert vectors into Cloudflare Vectorize:`);
	console.log(
		`  npx wrangler vectorize insert fredericton-docs --file=${OUTPUT_FILE}`
	);
}

main().catch(console.error);
