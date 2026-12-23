import { BLOCK_PAIRS } from '../rules/teluSyntax';

export type ValidationMode = 'strict' | 'relaxed';

export interface AnalyzeOptions {
	/** When true (unsaved active typing), suppresses premature unclosed top-level unit errors until `algoritma` starts or file is saved */
	readonly isTypingDraft?: boolean;
}

export interface LintIssue {
	readonly line: number;
	readonly startCol: number;
	readonly endCol: number;
	readonly message: string;
	readonly severity: 'error' | 'warning';
	readonly code: string;
}

interface OpenBlock {
	readonly keyword: string;
	readonly expectedClose: string;
	readonly line: number;
	readonly col: number;
	readonly strictOnly: boolean;
	hasElse?: boolean;
	hasAlgoritma?: boolean;
}

const OPENER_TO_PAIR = new Map(BLOCK_PAIRS.map((p) => [p.open, p]));
const CLOSER_TO_PAIR = new Map(BLOCK_PAIRS.map((p) => [p.close, p]));

interface UnclosedComment {
	readonly line: number;
	readonly col: number;
	readonly kind: '{' | '/*';
}

interface InvalidCharLiteral {
	readonly line: number;
	readonly startCol: number;
	readonly endCol: number;
	readonly literal: string;
}

interface UnclosedString {
	readonly line: number;
	readonly col: number;
	readonly kind: '"' | "'";
}

interface MaskResult {
	readonly lines: string[];
	readonly commentStrippedLines: string[];
	readonly unclosedComments: UnclosedComment[];
	readonly unclosedStrings: UnclosedString[];
	readonly invalidCharLiterals: InvalidCharLiteral[];
}

const VALID_CHAR_LITERAL_REGEX =
	/^'(?:\\(?:[abfnrtv\\']|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{3})|[^'\\])'$/u;

/**
 * Replaces comments (`{...}`, `/*...*\/`, `//...`) and string/char literals with spaces
 * while keeping exact line breaks and column offsets intact. Also produces `commentStrippedLines`
 * (comments masked, string/char literals preserved) and tracks unclosed comments, unclosed quotes,
 * and invalid single-quoted char literals.
 */
function maskCommentsAndStrings(text: string): MaskResult {
	const chars = text.split('');
	const noCommentChars = text.split('');
	const invalidCharLiterals: InvalidCharLiteral[] = [];
	const unclosedStrings: UnclosedString[] = [];
	let i = 0;
	let line = 0;
	let col = 0;
	let inCurly = false;
	let inBlock = false;
	let inLine = false;
	let quote: '"' | "'" | null = null;
	let quoteStart: UnclosedString | null = null;
	let charStart: { line: number; col: number; idx: number } | null = null;
	let commentOpen: UnclosedComment | null = null;

	while (i < chars.length) {
		const ch = chars[i];
		const next = chars[i + 1];

		if (ch === '\n') {
			if (quote && quoteStart) {
				unclosedStrings.push(quoteStart);
			}
			inLine = false;
			quote = null;
			quoteStart = null;
			charStart = null;
			line++;
			col = 0;
			i++;
			continue;
		}
		if (ch === '\r') {
			i++;
			continue;
		}

		if (inLine) {
			chars[i] = ' ';
			noCommentChars[i] = ' ';
			i++;
			col++;
			continue;
		}
		if (inCurly) {
			chars[i] = ' ';
			noCommentChars[i] = ' ';
			if (ch === '}') {
				inCurly = false;
				commentOpen = null;
			}
			i++;
			col++;
			continue;
		}
		if (inBlock) {
			chars[i] = ' ';
			noCommentChars[i] = ' ';
			if (ch === '*' && next === '/') {
				chars[i + 1] = ' ';
				noCommentChars[i + 1] = ' ';
				inBlock = false;
				commentOpen = null;
				i += 2;
				col += 2;
				continue;
			}
			i++;
			col++;
			continue;
		}
		if (quote) {
			chars[i] = ' ';
			if (ch === '\\' && next && next !== '\n') {
				chars[i + 1] = ' ';
				i += 2;
				col += 2;
				continue;
			}
			if (ch === quote) {
				if (quote === "'" && charStart) {
					const literal = text.slice(charStart.idx, i + 1);
					if (!VALID_CHAR_LITERAL_REGEX.test(literal)) {
						invalidCharLiterals.push({
							line: charStart.line,
							startCol: charStart.col,
							endCol: col + 1,
							literal,
						});
					}
				}
				quote = null;
				quoteStart = null;
				charStart = null;
			}
			i++;
			col++;
			continue;
		}

		if (ch === '/' && next === '/') {
			inLine = true;
			chars[i] = ' ';
			chars[i + 1] = ' ';
			noCommentChars[i] = ' ';
			noCommentChars[i + 1] = ' ';
			i += 2;
			col += 2;
			continue;
		}
		if (ch === '/' && next === '*') {
			inBlock = true;
			commentOpen = { line, col, kind: '/*' };
			chars[i] = ' ';
			chars[i + 1] = ' ';
			noCommentChars[i] = ' ';
			noCommentChars[i + 1] = ' ';
			i += 2;
			col += 2;
			continue;
		}
		if (ch === '{') {
			inCurly = true;
			commentOpen = { line, col, kind: '{' };
			chars[i] = ' ';
			noCommentChars[i] = ' ';
			i++;
			col++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			quoteStart = { line, col, kind: ch };
			if (ch === "'") {
				charStart = { line, col, idx: i };
			}
			chars[i] = ' ';
			i++;
			col++;
			continue;
		}

		i++;
		col++;
	}

	if (quote && quoteStart) {
		unclosedStrings.push(quoteStart);
	}

	return {
		lines: chars.join('').split(/\r?\n/),
		commentStrippedLines: noCommentChars.join('').split(/\r?\n/),
		unclosedComments: commentOpen ? [commentOpen] : [],
		unclosedStrings,
		invalidCharLiterals,
	};
}

/** Extracts parameter identifiers from a procedure/function header parameter list */
function extractParamNames(paramList: string): string[] {
	const names: string[] = [];
	const groups = paramList.match(/(?:(?:in\/out|in|out)\s+)?[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:/gi);
	if (!groups) {
		return names;
	}
	for (const group of groups) {
		const cleaned = group
			.replace(/:\s*$/, '')
			.replace(/^\s*(?:in\/out|in|out)\s+/i, '');
		for (const part of cleaned.split(',')) {
			const id = part.trim();
			if (/^[A-Za-z_]\w*$/.test(id)) {
				names.push(id);
			}
		}
	}
	return names;
}

/** Returns true if a trimmed line looks like an algorithmic instruction rather than a kamus declaration */
function looksLikeInstruction(
	trimmed: string,
	declaredProcedures: ReadonlySet<string>
): boolean {
	return (
		/^(if|else|elseif|while|for|repeat|until|return)\b/i.test(trimmed) ||
		/^[A-Za-z_]\w*\s*\(/.test(trimmed) ||
		/(?:<-|←|=)/.test(trimmed) ||
		(/^[A-Za-z_]\w*$/.test(trimmed) && declaredProcedures.has(trimmed))
	);
}

/** Pre-scans masked lines for zero-parameter procedure names (callable without `()`) */
function collectDeclaredProcedureNames(maskedLines: readonly string[]): Set<string> {
	const names = new Set<string>();
	for (const line of maskedLines) {
		const m = /^\s*procedure\s+([A-Za-z_]\w*)(?:\s*\(\s*\))?\s*$/i.exec(line);
		if (m) {
			names.add(m[1]);
		}
	}
	return names;
}

/** Pre-scans masked lines for all declared procedure & function names (including forward declarations) */
function collectAllSubprogramNames(maskedLines: readonly string[]): Set<string> {
	const names = new Set<string>();
	for (const line of maskedLines) {
		const m = /^\s*(?:procedure|function)\s+([A-Za-z_]\w*)\b/i.exec(line);
		if (m) {
			names.add(m[1]);
		}
	}
	return names;
}

const CONTROL_OR_IO_KEYWORDS = new Set([
	'if',
	'else',
	'elseif',
	'endif',
	'while',
	'endwhile',
	'for',
	'endfor',
	'repeat',
	'until',
	'return',
	'endprogram',
	'endprocedure',
	'endfunction',
	'input',
	'output',
	'read',
	'write',
	'print',
	'scan',
]);

const EXPR_IGNORED_WORDS = new Set([
	...CONTROL_OR_IO_KEYWORDS,
	'then',
	'do',
	'to',
	'div',
	'mod',
	'and',
	'or',
	'not',
	'true',
	'false',
	'len',
	'in',
	'out',
	'of',
	'array',
]);

/** Checks balanced `()` / `[]` and empty `[]` subscript on a masked line (strings/comments already spaces) */
function checkLineDelimiters(rawMaskedLine: string, lineIdx: number, issues: LintIssue[]): void {
	const stack: { ch: '(' | '['; col: number }[] = [];
	for (let col = 0; col < rawMaskedLine.length; col++) {
		const ch = rawMaskedLine[col];
		if (ch === '(' || ch === '[') {
			stack.push({ ch, col });
		} else if (ch === ')' || ch === ']') {
			const expected = ch === ')' ? '(' : '[';
			if (stack.length > 0 && stack[stack.length - 1].ch === expected) {
				stack.pop();
			} else {
				issues.push({
					line: lineIdx,
					startCol: col,
					endCol: col + 1,
					message: `Tanda kurung '${ch}' tidak memiliki pasangan pembuka '${expected}'.`,
					severity: 'error',
					code: 'unbalanced-delimiter',
				});
			}
		}
	}
	for (const open of stack) {
		const close = open.ch === '(' ? ')' : ']';
		issues.push({
			line: lineIdx,
			startCol: open.col,
			endCol: open.col + 1,
			message: `Tanda kurung '${open.ch}' belum ditutup dengan '${close}'.`,
			severity: 'error',
			code: 'unbalanced-delimiter',
		});
	}

	const emptySubRegex = /\[\s*\]/g;
	let m: RegExpExecArray | null;
	while ((m = emptySubRegex.exec(rawMaskedLine)) !== null) {
		issues.push({
			line: lineIdx,
			startCol: m.index,
			endCol: m.index + m[0].length,
			message: "Indeks array '[]' tidak boleh kosong.",
			severity: 'error',
			code: 'empty-subscript',
		});
	}
}

/** Returns true if an expression (with literals intact, comments stripped) ends with a dangling operator */
function hasTrailingOperator(exprWithLiterals: string): boolean {
	const s = exprWithLiterals.trim();
	if (!s || /(?:<-|←|->|→)$/.test(s)) {
		return false;
	}
	return /(?:[+\-*/]|==|!=|<>|<=|>=|<|>|\b(?:and|or|not|div|mod))$/i.test(s);
}

/**
 * Checks every variable reference inside a masked expression slice (strings/comments already spaces)
 * and flags identifiers not declared in `scopeDeclared` or `allSubprograms`, skipping `.field` and `fn(...)`.
 */
function checkExpressionIdentifiers(
	maskedExpr: string,
	exprStartCol: number,
	lineIdx: number,
	scopeDeclared: ReadonlySet<string>,
	allSubprograms: ReadonlySet<string>,
	issues: LintIssue[],
	reportedOnLine: Set<string>
): void {
	const identRe = /[A-Za-z_]\w*/g;
	let m: RegExpExecArray | null;
	while ((m = identRe.exec(maskedExpr)) !== null) {
		const id = m[0];
		const idx = m.index;
		const before = maskedExpr.slice(0, idx);
		// Only treat `[eE]...` as a scientific-notation exponent when preceded by a real numeric literal
		// (NOT an identifier ending in digits followed by `.`, e.g. `m1.email` or `m1.e5`).
		const alreadyHasExp = /(?:^|[^\w.])(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(before);
		const hasNumericPrefix =
			alreadyHasExp || /(?:^|[^\w.])(?:\d+(?:\.\d*)?|\.\d+)$/.test(before);
		if (idx > 0 && hasNumericPrefix) {
			const after = maskedExpr.slice(idx + id.length);
			if (!alreadyHasExp && /^[eE]\d+$/.test(id) && !after.startsWith('.')) {
				continue; // valid unsigned exponent like `1e5`, `1.5E10`
			}
			if (!alreadyHasExp && /^[eE]$/.test(id) && /^[+-]\d+(?![.\w])/.test(after)) {
				continue; // valid signed exponent like `1e-3`, `1.5E+4`
			}
			if (/^[eE]/i.test(id)) {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + idx,
					endCol: exprStartCol + idx + id.length,
					message:
						"Eksponen angka tidak valid atau tidak lengkap (harus diikuti digit, misal '1e5' atau '1e-2' tanpa spasi).",
					severity: 'error',
					code: 'invalid-number-literal',
				});
				continue;
			}
		}
		if (idx > 0 && maskedExpr[idx - 1] === '.') {
			continue; // struct field access like `.nim`
		}
		if (/^\s*\(/.test(maskedExpr.slice(idx + id.length))) {
			continue; // function or procedure call name like `cariIndex(...)`
		}
		if (EXPR_IGNORED_WORDS.has(id.toLowerCase())) {
			continue;
		}
		if (scopeDeclared.has(id) || allSubprograms.has(id) || reportedOnLine.has(id)) {
			continue;
		}
		reportedOnLine.add(id);
		issues.push({
			line: lineIdx,
			startCol: exprStartCol + idx,
			endCol: exprStartCol + idx + id.length,
			message: `Variabel '${id}' belum dideklarasikan di blok kamus.`,
			severity: 'warning',
			code: 'undeclared-variable',
		});
	}
}

/**
 * Validates an assignment LHS (`x`, `T [1]`, `T[T[T[1]]]`, `M[1, 2]`, `T[i].nim`) with arbitrary
 * balanced bracket depth and returns the root identifier name, or `undefined` if invalid.
 */
function extractValidLhsBase(lhs: string): string | undefined {
	const s = lhs.trim();
	const headMatch = /^([A-Za-z_]\w*)/.exec(s);
	if (!headMatch) {
		return undefined;
	}
	const baseName = headMatch[1];
	let i = baseName.length;
	while (i < s.length) {
		let j = i;
		while (j < s.length && /\s/.test(s[j])) {
			j++;
		}
		if (j < s.length && s[j] === '[') {
			let depth = 0;
			let k = j;
			for (; k < s.length; k++) {
				if (s[k] === '[') {
					depth++;
				} else if (s[k] === ']') {
					depth--;
					if (depth === 0) {
						break;
					}
				}
			}
			if (depth !== 0) {
				return undefined;
			}
			i = k + 1;
			continue;
		}
		if (s[i] === '.') {
			const fieldMatch = /^\.([A-Za-z_]\w*)/.exec(s.slice(i));
			if (!fieldMatch) {
				return undefined;
			}
			i += fieldMatch[0].length;
			continue;
		}
		return undefined;
	}
	return baseName;
}

/**
 * Returns true for natural-language free-text pseudocode notes (3+ plain alphabetic words,
 * no operators/digits/delimiters, first word not a declared variable or keyword),
 * e.g. `Tampilkan ringkasan akhir ke layar`, which convert to `// TODO: ...`.
 */
function isFreeTextProse(
	lineWithLiterals: string,
	scopeDeclared: ReadonlySet<string>
): boolean {
	if (!/^[A-Za-z]+(?:\s+[A-Za-z]+){2,}$/.test(lineWithLiterals)) {
		return false;
	}
	const firstWord = lineWithLiterals.split(/\s+/)[0];
	if (scopeDeclared.has(firstWord) || EXPR_IGNORED_WORDS.has(firstWord.toLowerCase())) {
		return false;
	}
	return true;
}

/** Formats an accurate Indonesian error message for a malformed kamus declaration */
function formatInvalidDeclarationMessage(text: string): string {
	if (/:=/.test(text)) {
		return "Format deklarasi di 'kamus' harus 'nama : tipe' (gunakan ':', bukan ':=').";
	}
	if (/:\s*$/.test(text)) {
		return "Tipe data belum dituliskan setelah tanda ':' pada deklarasi di 'kamus'.";
	}
	if (/=/.test(text)) {
		return "Format deklarasi di 'kamus' harus 'nama : tipe' (gunakan ':', bukan '=').";
	}
	return "Format deklarasi di 'kamus' harus 'nama : tipe' (kurang tanda ':').";
}

/** Returns true if a trimmed line looks like a typo'd kamus declaration using `=` or `:=` instead of `:` */
function looksLikeTypoDeclaration(trimmed: string, knownTypes: ReadonlySet<string>): boolean {
	const eqMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:?=\s*(.+)$/.exec(trimmed);
	if (!eqMatch) {
		return false;
	}
	const rhs = eqMatch[2].trim().toLowerCase();
	if (/^array\b/.test(rhs)) {
		return true;
	}
	return knownTypes.has(rhs);
}

/** Looks ahead in the current unit to check whether an `algoritma` header appears later */
function hasAlgoritmaAhead(maskedLines: readonly string[], fromLineIdx: number): boolean {
	for (let k = fromLineIdx + 1; k < maskedLines.length; k++) {
		const t = maskedLines[k].trim().toLowerCase();
		if (!t) {
			continue;
		}
		if (/^algoritma\b/.test(t)) {
			return true;
		}
		if (/^(endprogram|endprocedure|endfunction|program)\b/.test(t)) {
			return false;
		}
	}
	return false;
}

/**
 * Joins a multi-line `procedure`/`function` header whose `(...)` parameter list spans multiple lines.
 * Returns undefined if single-line or if `)` is never closed before the next section/unit boundary.
 */
function collectMultilineSubprogramHeader(
	maskedLines: readonly string[],
	startLineIdx: number
): { joined: string; endLineIdx: number } | undefined {
	const firstTrimmed = maskedLines[startLineIdx].trim();
	if (!/^(?:procedure|function)\s+[A-Za-z_]\w*\s*\(/i.test(firstTrimmed)) {
		return undefined;
	}

	const countParens = (s: string): number => {
		let bal = 0;
		for (let i = 0; i < s.length; i++) {
			if (s[i] === '(') {
				bal++;
			} else if (s[i] === ')') {
				bal--;
			}
		}
		return bal;
	};

	let balance = countParens(firstTrimmed);
	if (balance <= 0) {
		return undefined;
	}

	const parts: string[] = [firstTrimmed];
	for (let j = startLineIdx + 1; j < maskedLines.length; j++) {
		const nextTrimmed = maskedLines[j].trim();
		if (!nextTrimmed) {
			continue;
		}
		if (
			/^(?:kamus|algoritma|program|procedure|function|endprogram|endprocedure|endfunction)\b/i.test(
				nextTrimmed
			)
		) {
			return undefined;
		}
		parts.push(nextTrimmed);
		balance += countParens(nextTrimmed);
		if (balance <= 0) {
			return { joined: parts.join(' '), endLineIdx: j };
		}
	}
	return undefined;
}

/**
 * Pure linter analyzer for Tel-U pseudocode documents (no VS Code host dependency).
 */
export function analyzeTeluDocument(
	text: string,
	mode: ValidationMode = 'strict',
	options: AnalyzeOptions = {}
): LintIssue[] {
	const issues: LintIssue[] = [];
	const {
		lines: maskedLines,
		commentStrippedLines,
		unclosedComments,
		unclosedStrings,
		invalidCharLiterals,
	} = maskCommentsAndStrings(text);
	for (const uc of unclosedComments) {
		const expected = uc.kind === '{' ? '}' : '*/';
		issues.push({
			line: uc.line,
			startCol: uc.col,
			endCol: uc.col + uc.kind.length,
			message: `Komentar '${uc.kind}' belum ditutup dengan '${expected}' sehingga sisa berkas terabaikan.`,
			severity: mode === 'strict' ? 'error' : 'warning',
			code: 'unclosed-comment',
		});
	}
	for (const us of unclosedStrings) {
		issues.push({
			line: us.line,
			startCol: us.col,
			endCol: us.col + 1,
			message: `Tanda kutip '${us.kind}' belum ditutup pada baris ini.`,
			severity: 'error',
			code: 'unclosed-string',
		});
	}
	for (const ic of invalidCharLiterals) {
		const isEscapedQuote = ic.literal === "'\\\"'";
		issues.push({
			line: ic.line,
			startCol: ic.startCol,
			endCol: ic.endCol,
			message: isEscapedQuote
				? "Escape '\\\"' tidak valid pada literal char di Go; gunakan '\"' tanpa backslash."
				: 'Literal char harus berisi tepat satu karakter Unicode (bukan kosong atau gabungan beberapa kode).',
			severity: 'error',
			code: 'invalid-char-literal',
		});
	}
	const blockStack: OpenBlock[] = [];

	const globalDeclared = new Set<string>();
	const knownTypes = new Set<string>(['integer', 'real', 'char', 'string', 'boolean']);
	const declaredProcedures = collectDeclaredProcedureNames(maskedLines);
	const allSubprograms = collectAllSubprogramNames(maskedLines);
	let scopeDeclared = new Set<string>();
	let currentSection: 'top' | 'kamus' | 'algoritma' = 'top';
	let currentUnit: 'none' | 'program' | 'procedure' | 'function' = 'none';
	let sawKamusInProgram = false;
	let sawAlgoritmaInUnit = false;
	let reportedMissingAlgoritma = false;
	let inStructType = false;

	for (let lineIdx = 0; lineIdx < maskedLines.length; lineIdx++) {
		const rawLine = maskedLines[lineIdx];
		const trimmed = rawLine.trim();
		if (!trimmed) {
			continue;
		}

		const firstCol = rawLine.search(/\S/);
		const lower = trimmed.toLowerCase();

		if (inStructType) {
			if (trimmed.includes('>')) {
				inStructType = false;
			}
			continue;
		}

		// Handle multi-line `procedure`/`function` headers before single-line delimiter validation
		const multilineHeader = collectMultilineSubprogramHeader(maskedLines, lineIdx);
		const effectiveTrimmed = multilineHeader ? multilineHeader.joined : trimmed;
		if (multilineHeader) {
			checkLineDelimiters(multilineHeader.joined, lineIdx, issues);
		} else {
			checkLineDelimiters(rawLine, lineIdx, issues);
		}

		const typeDeclMatch = /^type\s+([A-Za-z_]\w*)/i.exec(trimmed);
		if (typeDeclMatch) {
			knownTypes.add(typeDeclMatch[1].toLowerCase());
			if (trimmed.includes('<') && !trimmed.includes('>')) {
				inStructType = true;
			}
			continue;
		}

		const constMatch = /^(?:constant|const)\s+([A-Za-z_]\w*)\b/i.exec(trimmed);
		if (constMatch) {
			if (currentUnit === 'none') {
				globalDeclared.add(constMatch[1]);
			} else {
				scopeDeclared.add(constMatch[1]);
			}
			const eqIdx = rawLine.indexOf('=');
			if (eqIdx !== -1) {
				checkExpressionIdentifiers(
					rawLine.slice(eqIdx + 1),
					eqIdx + 1,
					lineIdx,
					new Set<string>([...globalDeclared, ...scopeDeclared]),
					allSubprograms,
					issues,
					new Set<string>()
				);
			}
			continue;
		}

		if (currentSection === 'kamus' && /^(procedure|function)\s+[A-Za-z_]\w*/i.test(effectiveTrimmed)) {
			if (multilineHeader) {
				lineIdx = multilineHeader.endLineIdx;
			}
			continue;
		}

		const unitMatch = /^(program|procedure|function)\b/i.exec(effectiveTrimmed);
		if (unitMatch) {
			const kw = unitMatch[1].toLowerCase();
			const pair = OPENER_TO_PAIR.get(kw);
			if (pair) {
				blockStack.push({
					keyword: kw,
					expectedClose: pair.close,
					line: lineIdx,
					col: firstCol,
					strictOnly: Boolean(pair.strictOnly),
				});
			}

			currentUnit = kw as 'program' | 'procedure' | 'function';
			currentSection = 'top';
			scopeDeclared = new Set<string>(globalDeclared);
			sawAlgoritmaInUnit = false;
			reportedMissingAlgoritma = false;
			if (kw === 'program') {
				sawKamusInProgram = false;
			}

			if (kw === 'procedure' || kw === 'function') {
				const parenMatch = /\(([^)]*)\)/.exec(effectiveTrimmed);
				if (parenMatch) {
					const paramContent = parenMatch[1].trim();
					for (const name of extractParamNames(paramContent)) {
						scopeDeclared.add(name);
					}
					if (
						kw === 'procedure' &&
						mode === 'strict' &&
						paramContent.length > 0 &&
						!/^(?:in\/out|in|out)\b/i.test(paramContent)
					) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message:
								"Parameter procedure wajib mencantumkan arah aliran data ('in', 'out', atau 'in/out').",
							severity: 'warning',
							code: 'missing-param-mode',
						});
					}
				}
			}
			if (multilineHeader) {
				lineIdx = multilineHeader.endLineIdx;
			}
			continue;
		}

		if (/^kamus\b/.test(lower)) {
			currentSection = 'kamus';
			if (currentUnit === 'program') {
				sawKamusInProgram = true;
			}
			continue;
		}
		if (/^algoritma\b/.test(lower)) {
			if (currentUnit === 'program' && !sawKamusInProgram) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: firstCol + 'algoritma'.length,
					message: "Program utama sebaiknya memiliki blok 'kamus' sebelum blok 'algoritma'.",
					severity: 'warning',
					code: 'missing-kamus',
				});
			}
			sawAlgoritmaInUnit = true;
			for (let k = blockStack.length - 1; k >= 0; k--) {
				if (['program', 'procedure', 'function'].includes(blockStack[k].keyword)) {
					blockStack[k].hasAlgoritma = true;
					break;
				}
			}
			currentSection = 'algoritma';
			continue;
		}

		if (currentSection === 'kamus') {
			// Unit closer encountered before `algoritma` -> report missing `algoritma` and let closer run
			if (/^(endprogram|endprocedure|endfunction)\b/i.test(trimmed)) {
				// Fall through to block closer check below
			} else {
				const invalidSegments: { text: string; startCol: number; endCol: number }[] = [];
				let validCount = 0;
				let searchOffset = 0;

				for (const rawSeg of rawLine.split(';')) {
					const segStart = searchOffset;
					searchOffset += rawSeg.length + 1;
					const segTrimmed = rawSeg.trim();
					if (!segTrimmed) {
						continue;
					}
					const leadWs = rawSeg.search(/\S/);
					const absStart = segStart + Math.max(0, leadWs);
					const absEnd = absStart + segTrimmed.length;

					const varMatch =
						/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(?!=)([A-Za-z_]\w*(?:\s*\[[^\]]*\]\s*of\s+.+)?)\s*$/i.exec(
							segTrimmed
						);
					if (varMatch) {
						validCount++;
						for (const namePart of varMatch[1].split(',')) {
							const id = namePart.trim();
							if (id) {
								scopeDeclared.add(id);
							}
						}
					} else {
						invalidSegments.push({ text: segTrimmed, startCol: absStart, endCol: absEnd });
					}
				}

				if (validCount > 0) {
					for (const bad of invalidSegments) {
						issues.push({
							line: lineIdx,
							startCol: bad.startCol,
							endCol: bad.endCol,
							message: formatInvalidDeclarationMessage(bad.text),
							severity: mode === 'strict' ? 'error' : 'warning',
							code: 'invalid-declaration',
						});
					}
					continue;
				}

				const isTypoDecl =
					looksLikeTypoDeclaration(trimmed, knownTypes) ||
					hasAlgoritmaAhead(maskedLines, lineIdx);
				// Only switch out of `kamus` when there is NO `algoritma` ahead and line is a real instruction
				if (!isTypoDecl && looksLikeInstruction(trimmed, declaredProcedures)) {
					if (currentUnit !== 'none' && !sawAlgoritmaInUnit && !reportedMissingAlgoritma) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: `Instruksi ditulis tanpa didahului blok 'algoritma' di dalam '${currentUnit}'.`,
							severity: 'error',
							code: 'missing-algoritma',
						});
						reportedMissingAlgoritma = true;
						currentSection = 'algoritma';
					} else {
						continue;
					}
				} else {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: formatInvalidDeclarationMessage(trimmed),
						severity: mode === 'strict' ? 'error' : 'warning',
						code: 'invalid-declaration',
					});
					continue;
				}
			}
		}

		const elseIfMatch = /^(else\s+if|elseif)\b/i.exec(trimmed);
		const isElseIf = Boolean(elseIfMatch);
		const isStandaloneElse = !isElseIf && /^else\b/i.test(trimmed);
		if (isElseIf || isStandaloneElse) {
			const kwLabel = elseIfMatch ? elseIfMatch[1].toLowerCase() : 'else';
			const top = blockStack[blockStack.length - 1];
			if (!top || top.keyword !== 'if') {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: firstCol + kwLabel.length,
					message: `'${kwLabel}' tidak memiliki blok 'if' yang aktif.`,
					severity: 'error',
					code: 'unexpected-else',
				});
			} else if (top.hasElse) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: firstCol + kwLabel.length,
					message: `'${kwLabel}' tidak boleh muncul setelah blok 'else'.`,
					severity: 'error',
					code: 'unexpected-else',
				});
			} else if (isStandaloneElse) {
				top.hasElse = true;
			}

			if (isElseIf && !/\bthen\b/i.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message: `Percabangan '${kwLabel}' harus disertai kata kunci 'then'.`,
					severity: 'error',
					code: 'missing-then',
				});
			} else if (isElseIf) {
				const headerWithLiterals = commentStrippedLines[lineIdx].trim();
				const condMatch = /^(?:else\s+if|elseif)\b(.*?)\bthen\b/i.exec(headerWithLiterals);
				if (condMatch && !condMatch[1].trim()) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: `Percabangan '${kwLabel}' harus memiliki kondisi sebelum 'then'.`,
						severity: 'error',
						code: 'missing-condition',
					});
				} else if (condMatch && hasTrailingOperator(condMatch[1])) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'then'.",
						severity: 'error',
						code: 'trailing-operator',
					});
				}
				if (/\bthen\s+\S/i.test(trimmed)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: `Blok '${kwLabel}' tidak boleh ditulis dalam satu baris; pisahkan isi ke baris baru.`,
						severity: 'error',
						code: 'inline-block',
					});
				}
			} else if (isStandaloneElse && /^else\s+\S/i.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message:
						"Blok 'else' tidak boleh ditulis dalam satu baris; pisahkan isi ke baris baru.",
					severity: 'error',
					code: 'inline-block',
				});
			}
		}

		const controlOpenMatch = !isElseIf ? /^(if|while|for|repeat)\b/i.exec(trimmed) : null;
		if (controlOpenMatch) {
			const kw = controlOpenMatch[1].toLowerCase();
			if (kw === 'if' && !/\bthen\b/i.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message: "Percabangan 'if' harus disertai kata kunci 'then'.",
					severity: 'error',
					code: 'missing-then',
				});
			} else if (kw === 'if') {
				const headerWithLiterals = commentStrippedLines[lineIdx].trim();
				const condMatch = /^if\b(.*?)\bthen\b/i.exec(headerWithLiterals);
				if (condMatch && !condMatch[1].trim()) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Percabangan 'if' harus memiliki kondisi sebelum 'then'.",
						severity: 'error',
						code: 'missing-condition',
					});
				} else if (condMatch && hasTrailingOperator(condMatch[1])) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'then'.",
						severity: 'error',
						code: 'trailing-operator',
					});
				}
				if (/\bthen\s+\S/i.test(trimmed)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message:
							"Blok 'if' tidak boleh ditulis dalam satu baris; pisahkan isi dan 'endif' ke baris baru.",
						severity: 'error',
						code: 'inline-block',
					});
				}
			} else if ((kw === 'while' || kw === 'for') && !/\bdo\b/i.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message: `Perulangan '${kw}' harus disertai kata kunci 'do'.`,
					severity: 'error',
					code: 'missing-do',
				});
			} else if (kw === 'while' || kw === 'for') {
				const headerWithLiterals = commentStrippedLines[lineIdx].trim();
				if (kw === 'while') {
					const condMatch = /^while\b(.*?)\bdo\b/i.exec(headerWithLiterals);
					if (condMatch && !condMatch[1].trim()) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: "Perulangan 'while' harus memiliki kondisi sebelum 'do'.",
							severity: 'error',
							code: 'missing-condition',
						});
					} else if (condMatch && hasTrailingOperator(condMatch[1])) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'do'.",
							severity: 'error',
							code: 'trailing-operator',
						});
					}
				} else if (
					!/^for\s+[A-Za-z_]\w*\s*(?:<-|←|=)\s*\S.+\bto\b\s+\S.+\bdo\b/i.test(
						headerWithLiterals
					)
				) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Format perulangan 'for' harus 'for <var> <- <awal> to <akhir> do'.",
						severity: 'error',
						code: 'invalid-for-header',
					});
				}
				if (/\bdo\s+\S/i.test(trimmed)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: `Perulangan '${kw}' tidak boleh ditulis dalam satu baris; pisahkan isi dan 'end${kw}' ke baris baru.`,
						severity: 'error',
						code: 'inline-block',
					});
				}
			} else if (kw === 'repeat' && /^repeat\s+\S/i.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message:
						"Perulangan 'repeat' tidak boleh ditulis dalam satu baris; pisahkan isi dan 'until' ke baris baru.",
					severity: 'error',
					code: 'inline-block',
				});
			}

			const pair = OPENER_TO_PAIR.get(kw);
			if (pair) {
				blockStack.push({
					keyword: kw,
					expectedClose: pair.close,
					line: lineIdx,
					col: firstCol,
					strictOnly: Boolean(pair.strictOnly),
				});
			}
		}

		const closeMatch =
			/^(endprogram|endprocedure|endfunction|endif|endwhile|endfor|until)\b/i.exec(trimmed) ??
			/\b(endif|endwhile|endfor)\s*$/i.exec(trimmed) ??
			(/^repeat\b/i.test(trimmed) ? /\b(until)\b/i.exec(trimmed) : null);

		if (closeMatch) {
			const closeKw = closeMatch[1].toLowerCase();
			const closeCol = rawLine.toLowerCase().lastIndexOf(closeKw);
			const expectedPair = CLOSER_TO_PAIR.get(closeKw);

			if (blockStack.length === 0) {
				issues.push({
					line: lineIdx,
					startCol: Math.max(0, closeCol),
					endCol: Math.max(0, closeCol) + closeKw.length,
					message: `Penutup '${closeKw}' tidak memiliki blok pembuka '${expectedPair?.open ?? ''}' yang sesuai.`,
					severity: 'error',
					code: 'unexpected-block-close',
				});
			} else {
				const top = blockStack[blockStack.length - 1];
				if (top.expectedClose === closeKw) {
					blockStack.pop();
				} else {
					const matchingIdx = [...blockStack]
						.reverse()
						.findIndex((b) => b.expectedClose === closeKw);
					if (matchingIdx !== -1) {
						const actualIdx = blockStack.length - 1 - matchingIdx;
						for (let k = blockStack.length - 1; k > actualIdx; k--) {
							const unclosed = blockStack.pop()!;
							if (!unclosed.strictOnly || mode === 'strict') {
								issues.push({
									line: unclosed.line,
									startCol: unclosed.col,
									endCol: unclosed.col + unclosed.keyword.length,
									message: `Blok '${unclosed.keyword}' belum ditutup dengan '${unclosed.expectedClose}'.`,
									severity: 'error',
									code: 'unclosed-block',
								});
							}
						}
						blockStack.pop();
					} else {
						issues.push({
							line: lineIdx,
							startCol: Math.max(0, closeCol),
							endCol: Math.max(0, closeCol) + closeKw.length,
							message: `Penutup '${closeKw}' tidak cocok dengan blok aktif '${top.keyword}' (seharusnya '${top.expectedClose}').`,
							severity: 'error',
							code: 'mismatched-block-close',
						});
					}
				}
			}

			if (['endprogram', 'endprocedure', 'endfunction'].includes(closeKw)) {
				if (currentUnit !== 'none' && !sawAlgoritmaInUnit && !reportedMissingAlgoritma) {
					issues.push({
						line: lineIdx,
						startCol: Math.max(0, closeCol),
						endCol: Math.max(0, closeCol) + closeKw.length,
						message: `Blok '${currentUnit}' tidak memiliki bagian 'algoritma' sebelum '${closeKw}'.`,
						severity: 'error',
						code: 'missing-algoritma',
					});
				}
				currentSection = 'top';
				currentUnit = 'none';
				sawAlgoritmaInUnit = false;
				reportedMissingAlgoritma = false;
			}
		}

		if (currentSection === 'algoritma') {
			const isConditionHeader = /^(?:if|else\s+if|elseif|while|until)\b/i.test(trimmed);
			const isForHeader = /^for\b/i.test(trimmed);
			const isControlCloserOrKeyword =
				/^(?:else|endif|endwhile|endfor|repeat|endprogram|endprocedure|endfunction)\b/i.test(
					trimmed
				);
			const lineWithLiterals = commentStrippedLines[lineIdx].trim();
			const reportedUndeclared = new Set<string>();
			let flaggedAssignEq = false;

			// `until` without condition
			if (/^until\b/i.test(trimmed)) {
				const untilRest = lineWithLiterals.replace(/^until\b/i, '').trim();
				if (!untilRest) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Perulangan 'repeat ... until' harus memiliki kondisi setelah 'until'.",
						severity: 'error',
						code: 'missing-condition',
					});
				}
			}

			// Dangling operator at end of line (excluding `<-` / `->` which have dedicated messages)
			if (!isControlCloserOrKeyword && hasTrailingOperator(lineWithLiterals)) {
				issues.push({
					line: lineIdx,
					startCol: Math.max(0, rawLine.trimEnd().length - 1),
					endCol: rawLine.trimEnd().length,
					message: 'Ekspresi tidak lengkap: operator di akhir baris tanpa operand.',
					severity: 'error',
					code: 'trailing-operator',
				});
			}

			if (!isConditionHeader && !(isForHeader && mode === 'relaxed')) {
				const assignEqMatch = /(?:^|[^=!<>+\-*/])(=)(?!=)/.exec(rawLine);
				if (assignEqMatch && assignEqMatch.index !== undefined) {
					flaggedAssignEq = true;
					const eqCol = assignEqMatch.index + assignEqMatch[0].length - 1;
					issues.push({
						line: lineIdx,
						startCol: eqCol,
						endCol: eqCol + 1,
						message: "Gunakan operator '<-' untuk penugasan nilai, bukan '='.",
						severity: mode === 'strict' ? 'error' : 'warning',
						code: 'assignment-operator',
					});
				}
			}

			// Check undeclared variables in conditions (`if`/`else if`/`elseif`/`while`/`until`) & `for` headers
			if (isConditionHeader || isForHeader) {
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
			} else if (isControlCloserOrKeyword) {
				// Pure structural marker (`else`, `endif`, `repeat`, etc.) — nothing further to check
			} else if (/(?:<-|←)/.test(trimmed)) {
				const arrowMatch = /(?:<-|←)/.exec(rawLine)!;
				const arrowIdx = arrowMatch.index;
				const arrowLen = arrowMatch[0].length;
				const lhsMasked = rawLine.slice(0, arrowIdx).trim();
				const rhsMasked = rawLine.slice(arrowIdx + arrowLen);
				const litArrowMatch = /(?:<-|←)/.exec(lineWithLiterals);
				const rhsLit = litArrowMatch
					? lineWithLiterals.slice(litArrowMatch.index + litArrowMatch[0].length).trim()
					: rhsMasked.trim();

				const validLhsBase = extractValidLhsBase(lhsMasked);
				if (!validLhsBase) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: Math.max(firstCol + 1, arrowIdx),
						message:
							"Sisi kiri operator '<-' harus berupa nama variabel, elemen array, atau field struct.",
						severity: 'error',
						code: 'invalid-assignment-lhs',
					});
				} else {
					const varName = validLhsBase;
					if (!scopeDeclared.has(varName)) {
						reportedUndeclared.add(varName);
						const varCol = rawLine.indexOf(varName);
						issues.push({
							line: lineIdx,
							startCol: Math.max(0, varCol),
							endCol: Math.max(0, varCol) + varName.length,
							message: `Variabel '${varName}' belum dideklarasikan di blok kamus.`,
							severity: 'warning',
							code: 'undeclared-variable',
						});
					}
					// Check any index expressions inside LHS like `T[k] <- 1`
					const bracketIdx = rawLine.indexOf('[', firstCol);
					if (bracketIdx !== -1 && bracketIdx < arrowIdx) {
						checkExpressionIdentifiers(
							rawLine.slice(bracketIdx, arrowIdx),
							bracketIdx,
							lineIdx,
							scopeDeclared,
							allSubprograms,
							issues,
							reportedUndeclared
						);
					}
				}

				if (!rhsLit) {
					issues.push({
						line: lineIdx,
						startCol: arrowIdx,
						endCol: arrowIdx + arrowLen,
						message: "Nilai di sebelah kanan operator '<-' belum dituliskan.",
						severity: 'error',
						code: 'incomplete-assignment',
					});
				} else {
					checkExpressionIdentifiers(
						rhsMasked,
						arrowIdx + arrowLen,
						lineIdx,
						scopeDeclared,
						allSubprograms,
						issues,
						reportedUndeclared
					);
				}
			} else if (/(?:->|→)/.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message: "Gunakan panah '<-' untuk penugasan nilai, bukan '->'.",
					severity: 'error',
					code: 'invalid-assignment-arrow',
				});
			} else if (/<\s+-/.test(trimmed)) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message: "Operator penugasan '<-' tidak boleh dipisah spasi ('< -').",
					severity: 'error',
					code: 'invalid-assignment-arrow',
				});
			} else if (flaggedAssignEq) {
				// Already reported `assignment-operator`; also validate variables on both sides
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
			} else if (/^return\b/i.test(trimmed)) {
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
			} else if (/^(?:input|output|read|write|print|scan)\s*\(/i.test(trimmed)) {
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
			} else {
				const spacedParenMatch =
					/^([A-Za-z_]\w*(?:\[[^\]]*\])*(?:\.[A-Za-z_]\w*)*)\s+\(/.exec(lineWithLiterals);
				const tightCallMatch = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(trimmed);
				const varNoAssignMatch =
					/^([A-Za-z_]\w*(?:\[[^\]]*\])*(?:\.[A-Za-z_]\w*)*)(?:\s+\S|\()/.exec(
						lineWithLiterals
					);

				if (spacedParenMatch) {
					const baseName = /^([A-Za-z_]\w*)/.exec(spacedParenMatch[1])![1];
					if (allSubprograms.has(baseName)) {
						checkExpressionIdentifiers(
							rawLine,
							0,
							lineIdx,
							scopeDeclared,
							allSubprograms,
							issues,
							reportedUndeclared
						);
					} else {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: firstCol + spacedParenMatch[1].length,
							message: `Operator assignment '<-' mungkin terlupa; gunakan '${spacedParenMatch[1]} <- ...'.`,
							severity: 'error',
							code: 'missing-assignment',
						});
					}
				} else if (
					tightCallMatch &&
					(!scopeDeclared.has(tightCallMatch[1]) || allSubprograms.has(tightCallMatch[1]))
				) {
					// Legitimate procedure/function call like `tukar(a, b)` or `y(x)`
					checkExpressionIdentifiers(
						rawLine,
						0,
						lineIdx,
						scopeDeclared,
						allSubprograms,
						issues,
						reportedUndeclared
					);
				} else if (/^[A-Za-z_]\w*$/.test(trimmed) && allSubprograms.has(trimmed)) {
					// Valid zero-parameter procedure call without parentheses, e.g. `Cetak`
				} else if (
					varNoAssignMatch &&
					scopeDeclared.has(/^([A-Za-z_]\w*)/.exec(varNoAssignMatch[1])![1]) &&
					!allSubprograms.has(/^([A-Za-z_]\w*)/.exec(varNoAssignMatch[1])![1])
				) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: firstCol + varNoAssignMatch[1].length,
						message: `Operator assignment '<-' belum ditulis setelah variabel '${varNoAssignMatch[1]}'; gunakan '${varNoAssignMatch[1]} <- ...'.`,
						severity: 'error',
						code: 'missing-assignment',
					});
				} else if (!isFreeTextProse(lineWithLiterals, scopeDeclared)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: 'Baris instruksi tidak dikenali atau sintaks tidak valid.',
						severity: 'error',
						code: 'invalid-statement',
					});
				}
			}
		}
	}

	for (const unclosed of blockStack) {
		if (unclosed.strictOnly && mode !== 'strict') {
			continue;
		}
		// While actively typing a unit before its `algoritma` section exists, avoid premature red squiggles
		if (
			options.isTypingDraft &&
			!unclosed.hasAlgoritma &&
			['program', 'procedure', 'function'].includes(unclosed.keyword)
		) {
			continue;
		}
		issues.push({
			line: unclosed.line,
			startCol: unclosed.col,
			endCol: unclosed.col + unclosed.keyword.length,
			message: `Blok '${unclosed.keyword}' belum ditutup dengan '${unclosed.expectedClose}'.`,
			severity: 'error',
			code: 'unclosed-block',
		});
	}

	return issues;
}
