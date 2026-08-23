/**
 * Suggestion Generation Script for Fredericton Chat
 *
 * This script processes markdown files and generates question suggestions using LLM.
 *
 * Usage:
 * 1. Set OPENROUTER_API_KEY environment variable
 * 2. Run: npx tsx scripts/generate-suggestions.ts
 * 3. Insert into D1: npx wrangler d1 execute boost-auth-db --local --file=./suggestions.sql
 */

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const DOCS_DIR = "/Users/bd/workspace/boost/scraped/markdown_pages";
const LLM_MODEL = "openai/gpt-4o-mini";
const BATCH_SIZE = 10;
const DELAY_MS = 200;
const QUESTIONS_PER_DOC = 5;

// Parse command line args for parallel execution
const args = process.argv.slice(2);
const START_INDEX = args[0] ? Number.parseInt(args[0], 10) : 0;
const END_INDEX = args[1] ? Number.parseInt(args[1], 10) : -1; // -1 means all
const OUTPUT_FILE = `./suggestions_${START_INDEX}.sql`;

interface DocMetadata {
	id: string;
	title: string;
	date: string;
	language: "en" | "fr";
	breadcrumb: string;
}

interface SuggestionRecord {
	id: string;
	question: string;
	language: "en" | "fr";
	sourceDocId: string;
	sourceUrl: string;
}

// Parse filename: 00002_about-fredericton_calendar-events_2023-07-12_en.md
function parseFilename(filename: string): DocMetadata {
	const withoutExt = filename.replace(".md", "");
	const parts = withoutExt.split("_");

	const id = parts[0];
	const language = parts[parts.length - 1] as "en" | "fr";
	const date = parts[parts.length - 2];
	const breadcrumb = parts.slice(1, -2).join(" > ");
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

// Generate questions using LLM
async function generateQuestions(
	content: string,
	language: "en" | "fr",
	apiKey: string
): Promise<string[]> {
	const languageInstruction =
		language === "fr"
			? "Generez des questions en francais que les citoyens poseraient."
			: "Generate questions in English that citizens would ask.";

	const prompt = `Based on this city service document, generate exactly ${QUESTIONS_PER_DOC} natural questions that a citizen might ask about this topic. Questions should be:
- Conversational and natural (how a real person would ask)
- Specific to the content provided
- Answerable from the document
- Varied in style (some starting with "How", "What", "When", "Where", "Can I", etc.)

${languageInstruction}

Document content:
${content.slice(0, 3000)}

Return ONLY a valid JSON array of ${QUESTIONS_PER_DOC} question strings, no other text. Example format: ["Question 1?", "Question 2?", "Question 3?", "Question 4?", "Question 5?"]`;

	const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			model: LLM_MODEL,
			messages: [{ role: "user", content: prompt }],
			temperature: 0.7,
		}),
	});

	if (!response.ok) {
		const error = await response.text();
		throw new Error(`LLM API error: ${response.status} - ${error}`);
	}

	const data = (await response.json()) as {
		choices: Array<{ message: { content: string } }>;
	};
	const responseText = data.choices[0].message.content.trim();

	// Extract JSON array from response (handle markdown code blocks)
	let jsonStr = responseText;
	if (responseText.includes("```")) {
		const match = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
		jsonStr = match?.[1]?.trim() || responseText;
	}

	try {
		const questions = JSON.parse(jsonStr) as string[];
		return questions.slice(0, QUESTIONS_PER_DOC);
	} catch {
		console.error("Failed to parse JSON:", jsonStr);
		return [];
	}
}

// Escape single quotes for SQL
function escapeSql(str: string): string {
	return str.replace(/'/g, "''");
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
	const allMdFiles = files.filter((f) => f.endsWith(".md")).sort();

	// Slice files based on command line args
	const endIdx = END_INDEX === -1 ? allMdFiles.length : END_INDEX;
	const mdFiles = allMdFiles.slice(START_INDEX, endIdx);
	console.log(`Processing files ${START_INDEX} to ${endIdx} (${mdFiles.length} files out of ${allMdFiles.length} total)`);

	const suggestions: SuggestionRecord[] = [];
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
				const textContent = removeYamlFrontmatter(content);

				// Skip very short documents
				if (textContent.length < 100) {
					skipped++;
					continue;
				}

				// Generate questions
				const questions = await generateQuestions(
					textContent,
					metadata.language,
					apiKey
				);

				for (const question of questions) {
					if (question && question.trim()) {
						suggestions.push({
							id: randomUUID(),
							question: question.trim(),
							language: metadata.language,
							sourceDocId: `${metadata.id}_${metadata.language}`,
							sourceUrl,
						});
					}
				}

				processed++;

				if (processed % 50 === 0) {
					console.log(
						`Processed ${processed}/${mdFiles.length} files (${suggestions.length} questions)...`
					);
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
	console.log(`  - Total questions: ${suggestions.length}`);

	// Write SQL INSERT statements
	console.log(`\nWriting suggestions to ${OUTPUT_FILE}...`);

	const sqlStatements = suggestions.map(
		(s) =>
			`INSERT INTO chat_suggestion (id, question, language, source_doc_id, source_url) VALUES ('${s.id}', '${escapeSql(s.question)}', '${s.language}', '${escapeSql(s.sourceDocId)}', '${escapeSql(s.sourceUrl)}');`
	);

	await writeFile(OUTPUT_FILE, sqlStatements.join("\n"));

	console.log(`\nDone! To insert suggestions into D1:`);
	console.log(
		`  npx wrangler d1 execute boost-auth-db --local --file=${OUTPUT_FILE}`
	);
}

main().catch(console.error);
