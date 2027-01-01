import * as vscode from 'vscode';
import { findSyntaxEntry, SyntaxEntry } from '../rules/teluSyntax';
import { getStudyMode } from './diagnosticsProvider';

const SPECIAL_TOKEN_PATTERNS: readonly RegExp[] = [
	/\bin\/out\b/gi,
	/\belse\s+if\b/gi,
	/<-|←|->|→|!=|<>|==/g,
];

/**
 * Resolves the token under the cursor, handling multi-character operators (`<-`, `->`, `!=`)
 * and composite Tel-U keywords (`in/out`, `else if`) before falling back to a standard word.
 */
function extractTokenAtPosition(
	document: vscode.TextDocument,
	position: vscode.Position
): { token: string; range: vscode.Range } | undefined {
	const lineText = document.lineAt(position.line).text;

	for (const pattern of SPECIAL_TOKEN_PATTERNS) {
		pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = pattern.exec(lineText)) !== null) {
			const start = match.index;
			const end = start + match[0].length;
			if (position.character >= start && position.character <= end) {
				const normalized = match[0].replace(/\s+/g, ' ');
				return {
					token: normalized,
					range: new vscode.Range(position.line, start, position.line, end),
				};
			}
		}
	}

	const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
	if (!wordRange) {
		return undefined;
	}

	return {
		token: document.getText(wordRange),
		range: wordRange,
	};
}

function formatHoverMarkdown(entry: SyntaxEntry): vscode.MarkdownString {
	const md = new vscode.MarkdownString();
	md.appendMarkdown(`### Tel-U Pseudocode: \`${entry.keyword}\`\n\n`);
	md.appendMarkdown(`${entry.description}\n\n`);
	md.appendMarkdown(`- **Notasi Tel-U:** \`${entry.teluSyntax}\`\n`);
	md.appendMarkdown(`- **Padanan Go:** \`${entry.goEquivalent}\`\n`);

	if (entry.aliases && entry.aliases.length > 0) {
		const aliasList = entry.aliases.map((a) => `\`${a}\``).join(', ');
		md.appendMarkdown(`- **Alias:** ${aliasList}\n`);
	}

	if (entry.examplePseudo) {
		md.appendMarkdown(`\n**Contoh Pseudocode:**\n`);
		md.appendCodeblock(entry.examplePseudo, 'telu-pseudo');
	}

	if (entry.exampleGo) {
		md.appendMarkdown(`**Padanan Go:**\n`);
		md.appendCodeblock(entry.exampleGo, 'go');
	}

	return md;
}

export class TeluHoverProvider implements vscode.HoverProvider {
	public provideHover(
		document: vscode.TextDocument,
		position: vscode.Position
	): vscode.Hover | undefined {
		if (getStudyMode(document.uri) === 'exam') {
			return undefined;
		}

		const resolved = extractTokenAtPosition(document, position);
		if (!resolved) {
			return undefined;
		}

		const entry = findSyntaxEntry(resolved.token);
		if (!entry) {
			return undefined;
		}

		return new vscode.Hover(formatHoverMarkdown(entry), resolved.range);
	}
}
