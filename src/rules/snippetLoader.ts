import * as fs from 'fs';

interface RawSnippetEntry {
	readonly prefix?: string | readonly string[];
	readonly body?: string | readonly string[];
	readonly description?: string;
}

export interface SnippetCompletionDef {
	readonly name: string;
	readonly prefix: string;
	readonly body: string;
	readonly description: string;
}

/**
 * Loads VS Code-format snippet definitions from `snippets/telu-pseudo.json`
 * so `TeluCompletionProvider` can serve them in Practice Mode and suppress them completely in Exam Mode.
 */
export function loadSnippetDefs(snippetsPath: string): SnippetCompletionDef[] {
	try {
		const raw = fs.readFileSync(snippetsPath, 'utf8');
		const parsed = JSON.parse(raw) as Record<string, RawSnippetEntry>;
		const result: SnippetCompletionDef[] = [];

		for (const [name, entry] of Object.entries(parsed)) {
			if (!entry || !entry.prefix || !entry.body) {
				continue;
			}
			const prefixes = Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix];
			const body = Array.isArray(entry.body) ? entry.body.join('\n') : String(entry.body);
			const description = entry.description ? String(entry.description) : name;

			for (const p of prefixes) {
				const prefix = String(p).trim();
				if (prefix) {
					result.push({ name, prefix, body, description });
				}
			}
		}

		return result;
	} catch {
		return [];
	}
}
