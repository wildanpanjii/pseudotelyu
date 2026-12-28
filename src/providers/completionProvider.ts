import * as path from 'path';
import * as vscode from 'vscode';
import { loadSnippetDefs, SnippetCompletionDef } from '../rules/snippetLoader';
import {
	ALL_SYNTAX_ENTRIES,
	BASIC_TYPES,
	CONTROL_FLOW_KEYWORDS,
	IO_KEYWORDS,
	isKeywordManagedBySnippets,
	LITERALS,
	OPERATORS,
	STRUCTURE_KEYWORDS,
	SUBPROGRAM_KEYWORDS,
	SyntaxCategory,
	SyntaxEntry,
} from '../rules/teluSyntax';
import { getStudyMode } from './diagnosticsProvider';

/** Keywords whose snippet templates are already provided by `snippets/telu-pseudo.json` (avoid duplicate autocomplete entries) */
export const SNIPPET_MANAGED_KEYWORDS = new Set<string>([
	'program',
	'type',
	'procedure',
	'function',
	'if',
	'else if',
	'for',
	'while',
	'repeat',
]);

type SectionContext = 'top' | 'kamus' | 'algoritma' | 'param';

function mapCategoryToKind(category: SyntaxCategory): vscode.CompletionItemKind {
	switch (category) {
		case 'type':
			return vscode.CompletionItemKind.TypeParameter;
		case 'io':
			return vscode.CompletionItemKind.Function;
		case 'operator':
			return vscode.CompletionItemKind.Operator;
		case 'literal':
			return vscode.CompletionItemKind.Constant;
		case 'subprogram':
			return vscode.CompletionItemKind.Method;
		case 'structure':
		case 'control':
		default:
			return vscode.CompletionItemKind.Keyword;
	}
}

function createCompletionItem(entry: SyntaxEntry, sortPrefix: string): vscode.CompletionItem {
	const item = new vscode.CompletionItem(entry.keyword, mapCategoryToKind(entry.category));
	item.detail = `Go: ${entry.goEquivalent}`;
	item.sortText = `${sortPrefix}_${entry.keyword}`;

	const md = new vscode.MarkdownString();
	md.appendMarkdown(`**${entry.keyword}** — ${entry.description}\n\n`);
	md.appendMarkdown(`- **Notasi Tel-U:** \`${entry.teluSyntax}\`\n`);
	md.appendMarkdown(`- **Padanan Go:** \`${entry.goEquivalent}\``);
	item.documentation = md;

	if (entry.snippet) {
		item.insertText = new vscode.SnippetString(entry.snippet);
	}

	return item;
}

/**
 * Determines which section of a Tel-U pseudocode document the cursor is currently in.
 */
function detectSectionContext(
	document: vscode.TextDocument,
	position: vscode.Position
): { section: SectionContext; afterColon: boolean } {
	const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
	const trimmedPrefix = linePrefix.trimStart().toLowerCase();

	// Inside a procedure/function parameter list: `procedure foo(in x : ...)`
	if (/^(procedure|function)\s+\w+\s*\([^)]*$/.test(trimmedPrefix)) {
		const afterColon = /:\s*\w*$/.test(linePrefix);
		return { section: 'param', afterColon };
	}

	const afterColon = /:\s*\w*$/.test(linePrefix);

	for (let line = position.line; line >= 0; line--) {
		const text = document.lineAt(line).text.trim().toLowerCase();
		if (!text || text.startsWith('{') || text.startsWith('//')) {
			continue;
		}
		if (/^algoritma\b/.test(text)) {
			return { section: 'algoritma', afterColon };
		}
		if (/^kamus\b/.test(text)) {
			return { section: 'kamus', afterColon };
		}
		if (/^(endprogram|endprocedure|endfunction)\b/.test(text)) {
			return { section: 'top', afterColon };
		}
	}

	return { section: 'top', afterColon };
}

/**
 * Extracts declared variable names and custom type names from the document
 * so autocomplete can suggest them inside `algoritma` and after `:`.
 */
function extractDocumentSymbols(document: vscode.TextDocument): {
	variables: { name: string; type: string }[];
	customTypes: string[];
} {
	const variables: { name: string; type: string }[] = [];
	const customTypes: string[] = [];
	const seenVars = new Set<string>();
	const seenTypes = new Set<string>();

	let inKamus = false;

	for (let i = 0; i < document.lineCount; i++) {
		const raw = document.lineAt(i).text.trim();
		const lower = raw.toLowerCase();

		if (/^kamus\b/.test(lower)) {
			inKamus = true;
			continue;
		}
		if (/^(algoritma|endprogram|endprocedure|endfunction)\b/.test(lower)) {
			inKamus = false;
			continue;
		}

		// Custom type declaration: `type Mhs < ... >` or `type tabInt : array ...`
		const typeMatch = /^type\s+([A-Za-z_]\w*)\b/i.exec(raw);
		if (typeMatch) {
			const typeName = typeMatch[1];
			if (!seenTypes.has(typeName)) {
				seenTypes.add(typeName);
				customTypes.push(typeName);
			}
			continue;
		}

		// Constant declaration: `constant NMAX : integer = 100`
		const constMatch = /^(?:constant|const)\s+([A-Za-z_]\w*)\s*:\s*([^=]+)/i.exec(raw);
		if (constMatch) {
			const name = constMatch[1];
			if (!seenVars.has(name)) {
				seenVars.add(name);
				variables.push({ name, type: constMatch[2].trim() });
			}
			continue;
		}

		if (!inKamus) {
			continue;
		}

		// Skip forward subprogram declarations and comments
		if (/^(procedure|function)\b/i.test(raw) || raw.startsWith('{') || raw.startsWith('//')) {
			continue;
		}

		// Variable declaration: `x, y : integer` (also supports semicolon-separated)
		const segments = raw.split(';');
		for (const seg of segments) {
			const varMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(seg.trim());
			if (!varMatch) {
				continue;
			}
			const varType = varMatch[2].trim();
			for (const namePart of varMatch[1].split(',')) {
				const name = namePart.trim();
				if (name && !seenVars.has(name)) {
					seenVars.add(name);
					variables.push({ name, type: varType });
				}
			}
		}
	}

	return { variables, customTypes };
}

function createSnippetCompletionItem(
	def: SnippetCompletionDef,
	sortPrefix: string
): vscode.CompletionItem {
	const item = new vscode.CompletionItem(def.prefix, vscode.CompletionItemKind.Snippet);
	item.detail = `${def.name} (Tel-U Snippet)`;
	item.sortText = `${sortPrefix}_${def.prefix}`;
	item.insertText = new vscode.SnippetString(def.body);

	const md = new vscode.MarkdownString();
	md.appendMarkdown(`**${def.name}** — ${def.description}\n\n`);
	md.appendCodeblock(def.body.replace(/\$\d+/g, ''), 'telu-pseudo');
	item.documentation = md;

	return item;
}

const TOP_LEVEL_SNIPPET_PREFIXES = new Set<string>([
	'prog',
	'program',
	'struct',
	'type',
	'proc',
	'procedure',
	'func',
	'function',
	'isfs',
]);

export class TeluCompletionProvider implements vscode.CompletionItemProvider {
	private readonly snippetDefs: readonly SnippetCompletionDef[];
	private readonly snippetPrefixes: ReadonlySet<string>;

	constructor(extensionPath?: string) {
		const rootDir = extensionPath ?? path.resolve(__dirname, '..', '..');
		const snippetsPath = path.join(rootDir, 'snippets', 'telu-pseudo.json');
		this.snippetDefs = loadSnippetDefs(snippetsPath);
		this.snippetPrefixes = new Set(this.snippetDefs.map((d) => d.prefix.toLowerCase()));
	}

	private createSnippetItems(section: 'top' | 'kamus' | 'algoritma'): vscode.CompletionItem[] {
		return this.snippetDefs.map((def) => {
			const isTopSnippet = TOP_LEVEL_SNIPPET_PREFIXES.has(def.prefix);
			let sortPrefix = '1';
			if (section === 'top' || section === 'kamus') {
				sortPrefix = isTopSnippet ? '0' : '3';
			} else {
				sortPrefix = isTopSnippet ? '3' : '1';
			}
			return createSnippetCompletionItem(def, sortPrefix);
		});
	}

	public provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position
	): vscode.CompletionItem[] {
		if (getStudyMode(document.uri) === 'exam') {
			return [];
		}

		const { section, afterColon } = detectSectionContext(document, position);
		const { variables, customTypes } = extractDocumentSymbols(document);
		const items: vscode.CompletionItem[] = [];
		const pushIfNotSnippetManaged = (entry: SyntaxEntry, sortPrefix: string): void => {
			if (!isKeywordManagedBySnippets(entry.keyword, SNIPPET_MANAGED_KEYWORDS, this.snippetPrefixes)) {
				items.push(createCompletionItem(entry, sortPrefix));
			}
		};

		// Right after `:` in kamus or parameter list -> prioritize types & array
		if (afterColon && (section === 'kamus' || section === 'param')) {
			for (const entry of BASIC_TYPES) {
				items.push(createCompletionItem(entry, '0'));
			}
			const arrayEntry = STRUCTURE_KEYWORDS.find((e) => e.keyword === 'array');
			if (arrayEntry) {
				items.push(createCompletionItem(arrayEntry, '1'));
			}
			for (const typeName of customTypes) {
				const typeItem = new vscode.CompletionItem(
					typeName,
					vscode.CompletionItemKind.Struct
				);
				typeItem.detail = 'Tipe bentukan (lokal)';
				typeItem.sortText = `0_${typeName}`;
				items.push(typeItem);
			}
			return items;
		}

		if (section === 'param') {
			const paramModes = SUBPROGRAM_KEYWORDS.filter((e) =>
				['in', 'out', 'in/out'].includes(e.keyword)
			);
			for (const entry of paramModes) {
				items.push(createCompletionItem(entry, '0'));
			}
			for (const entry of BASIC_TYPES) {
				items.push(createCompletionItem(entry, '1'));
			}
			return items;
		}

		if (section === 'top') {
			const topEntries = [
				...STRUCTURE_KEYWORDS.filter((e) =>
					['kamus', 'algoritma', 'constant'].includes(e.keyword)
				),
			];
			return [
				...topEntries.map((entry) => createCompletionItem(entry, '0')),
				...this.createSnippetItems('top'),
			];
		}

		if (section === 'kamus') {
			for (const entry of BASIC_TYPES) {
				items.push(createCompletionItem(entry, '1'));
			}
			for (const entry of STRUCTURE_KEYWORDS) {
				if (['constant', 'array', 'of', 'algoritma'].includes(entry.keyword)) {
					pushIfNotSnippetManaged(entry, '0');
				}
			}
			for (const typeName of customTypes) {
				const typeItem = new vscode.CompletionItem(
					typeName,
					vscode.CompletionItemKind.Struct
				);
				typeItem.detail = 'Tipe bentukan (lokal)';
				typeItem.sortText = `1_${typeName}`;
				items.push(typeItem);
			}
			items.push(...this.createSnippetItems('kamus'));
			return items;
		}

		// section === 'algoritma'
		for (const entry of CONTROL_FLOW_KEYWORDS) {
			pushIfNotSnippetManaged(entry, '1');
		}
		for (const entry of IO_KEYWORDS) {
			items.push(createCompletionItem(entry, '1'));
		}
		for (const entry of OPERATORS) {
			if (/^[a-z]+$/i.test(entry.keyword)) {
				items.push(createCompletionItem(entry, '2'));
			}
		}
		for (const entry of LITERALS) {
			items.push(createCompletionItem(entry, '2'));
		}
		for (const entry of SUBPROGRAM_KEYWORDS) {
			if (['return', 'endprocedure', 'endfunction'].includes(entry.keyword)) {
				items.push(createCompletionItem(entry, '2'));
			}
		}
		const endProgram = STRUCTURE_KEYWORDS.find((e) => e.keyword === 'endprogram');
		if (endProgram) {
			items.push(createCompletionItem(endProgram, '2'));
		}

		for (const v of variables) {
			const varItem = new vscode.CompletionItem(v.name, vscode.CompletionItemKind.Variable);
			varItem.detail = `${v.name} : ${v.type}`;
			varItem.sortText = `0_${v.name}`;
			items.push(varItem);
		}

		items.push(...this.createSnippetItems('algoritma'));

		// Fallback safety: if nothing matched, expose all entries
		if (items.length === 0) {
			return ALL_SYNTAX_ENTRIES.map((entry) => createCompletionItem(entry, '9'));
		}

		return items;
	}
}
