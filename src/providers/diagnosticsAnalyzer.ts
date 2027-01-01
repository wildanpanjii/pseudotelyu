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

/** Pre-scans masked lines for all declared `type <Name>` identifiers (including forward references) */
function collectDeclaredTypeNames(maskedLines: readonly string[]): Set<string> {
	const types = new Set<string>(['integer', 'real', 'char', 'string', 'boolean']);
	for (const line of maskedLines) {
		const m = /^\s*type\s+([A-Za-z_]\w*)\b/i.exec(line);
		if (m) {
			types.add(m[1].toLowerCase());
		}
	}
	return types;
}

/** Indonesian basic type terms from Modul 2 Tabel 2-3 accepted as aliases in Relaxed Mode */
const RELAXED_TYPE_ALIASES: Readonly<Record<string, string>> = {
	karakter: 'char',
	logikal: 'boolean',
};

/** Validates a Tel-U type expression (basic type, declared custom type, or `array [...] of <elemType>`) */
function validateTeluTypeExpr(
	rawType: string,
	knownTypes: ReadonlySet<string>,
	mode: ValidationMode = 'strict'
):
	| { ok: true }
	| {
			ok: false;
			code: 'invalid-struct-field' | 'unknown-type' | 'non-standard-type';
			message: string;
	  } {
	const t = rawType.trim();
	if (!t) {
		return {
			ok: false,
			code: 'invalid-struct-field',
			message: "Tipe data belum dituliskan setelah ':'.",
		};
	}

	if (/^array\b/i.test(t)) {
		const arrMatch = /^array\s*\[\s*([^\]]*)\s*\]\s*of\s*(.*)$/i.exec(t);
		if (!arrMatch) {
			return {
				ok: false,
				code: 'invalid-struct-field',
				message: "Format tipe array harus 'array [<batas>] of <tipe>'.",
			};
		}
		if (!arrMatch[1].trim()) {
			return {
				ok: false,
				code: 'invalid-struct-field',
				message: "Batas indeks array '[...]' tidak boleh kosong.",
			};
		}
		if (!arrMatch[2].trim()) {
			return {
				ok: false,
				code: 'invalid-struct-field',
				message: "Tipe elemen array setelah 'of' belum dituliskan.",
			};
		}
		return validateTeluTypeExpr(arrMatch[2].trim(), knownTypes, mode);
	}

	if (!/^[A-Za-z_]\w*$/.test(t)) {
		return {
			ok: false,
			code: 'invalid-struct-field',
			message: `Tipe data '${t}' tidak valid.`,
		};
	}

	const lower = t.toLowerCase();
	if (!knownTypes.has(lower)) {
		const canonical = RELAXED_TYPE_ALIASES[lower];
		if (canonical) {
			if (mode === 'relaxed') {
				return { ok: true };
			}
			return {
				ok: false,
				code: 'non-standard-type',
				message: `Tipe data '${t}' adalah alias non-baku; pada Strict Mode gunakan '${canonical}' (atau beralih ke Relaxed Mode).`,
			};
		}
		return {
			ok: false,
			code: 'unknown-type',
			message: `Tipe data '${t}' tidak dikenal (gunakan integer, real, char, string, boolean, atau tipe bentukan yang sudah dideklarasikan).`,
		};
	}

	return { ok: true };
}

/**
 * Validates one or more Tel-U struct field declarations on a single line or inline `< ... >` body:
 * checks missing `:` / type, invalid field names, duplicate field names, and unknown/typo types.
 */
function validateStructFieldText(
	text: string,
	lineIdx: number,
	colOffset: number,
	structFields: Set<string>,
	knownTypes: ReadonlySet<string>,
	issues: LintIssue[],
	mode: ValidationMode = 'strict'
): void {
	const trimmedAll = text.trim();
	if (!trimmedAll) {
		return;
	}

	if (trimmedAll.includes('<')) {
		issues.push({
			line: lineIdx,
			startCol: colOffset,
			endCol: colOffset + trimmedAll.length,
			message: "Tanda '<' tidak valid di dalam isi deklarasi struct.",
			severity: 'error',
			code: 'invalid-struct-field',
		});
		return;
	}

	// Split by `;` outside `[...]`
	const semiSegments: { text: string; start: number }[] = [];
	let cur = '';
	let segStart = 0;
	let bracketDepth = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (ch === ';' && bracketDepth === 0) {
			semiSegments.push({ text: cur, start: segStart });
			cur = '';
			segStart = i + 1;
			continue;
		}
		cur += ch;
	}
	semiSegments.push({ text: cur, start: segStart });

	for (let sIdx = 0; sIdx < semiSegments.length; sIdx++) {
		const seg = semiSegments[sIdx];
		if (!seg.text.trim()) {
			continue;
		}
		if (/^\s*,\s*$/.test(seg.text)) {
			const commaPos = colOffset + seg.start + seg.text.indexOf(',');
			issues.push({
				line: lineIdx,
				startCol: commaPos,
				endCol: commaPos + 1,
				message: "Deklarasi field struct tidak valid (koma tanpa field).",
				severity: 'error',
				code: 'invalid-struct-field',
			});
			continue;
		}
		// Strip at most one optional trailing comma at the end of a non-empty line/segment
		const strippedTrailing = seg.text.replace(/,\s*$/, '');

		// Split comma-separated field groups like `x : real, y : real` (only split `,` AFTER `:` + type token outside `[...]`)
		const groups: { text: string; start: number }[] = [];
		let gCur = '';
		let gStart = seg.start;
		let sawColon = false;
		let sawTypeChar = false;
		let bDepth = 0;

		for (let i = 0; i < strippedTrailing.length; i++) {
			const ch = strippedTrailing[i];
			if (ch === '[') {
				bDepth++;
			} else if (ch === ']') {
				bDepth = Math.max(0, bDepth - 1);
			} else if (ch === ':' && bDepth === 0 && !sawColon) {
				sawColon = true;
			} else if (sawColon && bDepth === 0 && !/\s/.test(ch) && ch !== ',') {
				sawTypeChar = true;
			} else if (ch === ',' && bDepth === 0 && sawColon && sawTypeChar) {
				groups.push({ text: gCur, start: gStart });
				gCur = '';
				gStart = seg.start + i + 1;
				sawColon = false;
				sawTypeChar = false;
				continue;
			}
			gCur += ch;
		}
		groups.push({ text: gCur, start: gStart });

		for (const grp of groups) {
			const leadWs = grp.text.search(/\S/);
			const gTrim = grp.text.trim();
			const absStart = colOffset + grp.start + Math.max(0, leadWs);
			const absEnd = absStart + Math.max(1, gTrim.length);

			if (!gTrim) {
				issues.push({
					line: lineIdx,
					startCol: absStart,
					endCol: absEnd,
					message: "Deklarasi field struct kosong atau memiliki koma berlebih.",
					severity: 'error',
					code: 'invalid-struct-field',
				});
				continue;
			}

			const colonIdx = gTrim.indexOf(':');
			if (colonIdx === -1) {
				issues.push({
					line: lineIdx,
					startCol: absStart,
					endCol: absEnd,
					message: "Format field struct harus 'nama : tipe' (kurang tanda ':' dan/atau tipe data).",
					severity: 'error',
					code: 'invalid-struct-field',
				});
				continue;
			}

			const namesPart = gTrim.slice(0, colonIdx).trim();
			const typePart = gTrim.slice(colonIdx + 1).trim();

			if (!namesPart) {
				issues.push({
					line: lineIdx,
					startCol: absStart,
					endCol: absEnd,
					message: "Nama field struct belum dituliskan sebelum ':'.",
					severity: 'error',
					code: 'invalid-struct-field',
				});
				continue;
			}

			const rawNames = namesPart.split(',');
			let validNames = true;
			for (const rawName of rawNames) {
				const fieldName = rawName.trim();
				if (!fieldName || !/^[A-Za-z_]\w*$/.test(fieldName)) {
					issues.push({
						line: lineIdx,
						startCol: absStart,
						endCol: absEnd,
						message: `Nama field struct '${fieldName || rawName}' tidak valid.`,
						severity: 'error',
						code: 'invalid-struct-field',
					});
					validNames = false;
					break;
				}
				if (structFields.has(fieldName)) {
					issues.push({
						line: lineIdx,
						startCol: absStart,
						endCol: absEnd,
						message: `Field '${fieldName}' terduplikasi di dalam deklarasi struct yang sama.`,
						severity: 'error',
						code: 'duplicate-struct-field',
					});
				} else {
					structFields.add(fieldName);
				}
			}

			if (!validNames) {
				continue;
			}

			const typeCheck = validateTeluTypeExpr(typePart, knownTypes, mode);
			if (!typeCheck.ok) {
				issues.push({
					line: lineIdx,
					startCol: absStart,
					endCol: absEnd,
					message: typeCheck.message,
					severity: 'error',
					code: typeCheck.code,
				});
			}
		}
	}
}

type ExprTokenKind =
	| 'OPERAND'
	| 'IDENT'
	| 'UNARY_KW'
	| 'BIN_OP'
	| 'SIGN_OP'
	| 'LPAREN'
	| 'RPAREN'
	| 'LBRACKET'
	| 'RBRACKET'
	| 'COMMA'
	| 'DOT'
	| 'INVALID_OP';

interface ExprToken {
	readonly kind: ExprTokenKind;
	readonly value: string;
	readonly start: number;
	readonly end: number;
}

/**
 * Validates mathematical/logical expression syntax (consecutive binary operators like `n * * r`,
 * missing operand before `)` / `]` / `,` like `(n + )` or `(5 div)`, empty `()`, missing operator
 * between operands, etc.) while keeping unary signs, `not`, scientific notation, and literals valid.
 */
function checkExpressionSyntax(
	exprWithLiterals: string,
	exprStartCol: number,
	lineIdx: number,
	issues: LintIssue[],
	skipEndTrailingOp = false
): void {
	const tokens: ExprToken[] = [];
	const s = exprWithLiterals;
	let i = 0;

	while (i < s.length) {
		const ch = s[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}

		// String / char literals -> single OPERAND token
		if (ch === '"' || ch === "'") {
			const quote = ch;
			const start = i;
			i++;
			while (i < s.length) {
				if (s[i] === '\\' && i + 1 < s.length) {
					i += 2;
					continue;
				}
				if (s[i] === quote) {
					i++;
					break;
				}
				i++;
			}
			tokens.push({ kind: 'OPERAND', value: s.slice(start, i), start, end: i });
			continue;
		}

		// Numeric literals (including valid scientific notation like `1.5e-3`, `1.e2`, `.5e2`)
		if (/\d/.test(ch) || (ch === '.' && i + 1 < s.length && /\d/.test(s[i + 1]))) {
			const start = i;
			if (ch === '.') {
				i++;
				while (i < s.length && /\d/.test(s[i])) {
					i++;
				}
			} else {
				while (i < s.length && /\d/.test(s[i])) {
					i++;
				}
				if (i < s.length && s[i] === '.') {
					i++;
					while (i < s.length && /\d/.test(s[i])) {
						i++;
					}
				}
			}
			const expMatch = /^[eE][+-]?\d+/.exec(s.slice(i));
			if (expMatch) {
				i += expMatch[0].length;
			}
			tokens.push({ kind: 'OPERAND', value: s.slice(start, i), start, end: i });
			continue;
		}

		// Identifiers & keyword operators
		if (/[A-Za-z_]/.test(ch)) {
			const start = i;
			while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) {
				i++;
			}
			const word = s.slice(start, i);
			const lower = word.toLowerCase();
			const afterDot = tokens.length > 0 && tokens[tokens.length - 1].kind === 'DOT';
			let kind: ExprTokenKind = 'IDENT';
			if (!afterDot) {
				if (lower === 'true' || lower === 'false') {
					kind = 'OPERAND';
				} else if (lower === 'not') {
					kind = 'UNARY_KW';
				} else if (lower === 'div' || lower === 'mod' || lower === 'and' || lower === 'or') {
					kind = 'BIN_OP';
				}
			}
			tokens.push({ kind, value: word, start, end: i });
			continue;
		}

		// Multi-character operators
		const two = s.slice(i, i + 2);
		if (two === '++' || two === '--' || two === '<-' || two === '->' || two === ':=') {
			tokens.push({ kind: 'INVALID_OP', value: two, start: i, end: i + 2 });
			i += 2;
			continue;
		}
		if (
			two === '==' ||
			two === '!=' ||
			two === '<>' ||
			two === '<=' ||
			two === '>=' ||
			two === '&&' ||
			two === '||' ||
			two === '<<' ||
			two === '>>' ||
			two === '&^'
		) {
			tokens.push({ kind: 'BIN_OP', value: two, start: i, end: i + 2 });
			i += 2;
			continue;
		}

		// Single-character tokens
		if (ch === '+' || ch === '-') {
			tokens.push({ kind: 'SIGN_OP', value: ch, start: i, end: i + 1 });
		} else if ('*/%<>=^&|'.includes(ch)) {
			tokens.push({ kind: 'BIN_OP', value: ch, start: i, end: i + 1 });
		} else if (ch === '(') {
			tokens.push({ kind: 'LPAREN', value: ch, start: i, end: i + 1 });
		} else if (ch === ')') {
			tokens.push({ kind: 'RPAREN', value: ch, start: i, end: i + 1 });
		} else if (ch === '[') {
			tokens.push({ kind: 'LBRACKET', value: ch, start: i, end: i + 1 });
		} else if (ch === ']') {
			tokens.push({ kind: 'RBRACKET', value: ch, start: i, end: i + 1 });
		} else if (ch === ',') {
			tokens.push({ kind: 'COMMA', value: ch, start: i, end: i + 1 });
		} else if (ch === '.') {
			tokens.push({ kind: 'DOT', value: ch, start: i, end: i + 1 });
		} else {
			tokens.push({ kind: 'INVALID_OP', value: ch, start: i, end: i + 1 });
		}
		i++;
	}

	if (tokens.length === 0) {
		return;
	}

	let expect: 'operand' | 'operator' = 'operand';
	let expectDotIdent = false;
	let prevKind: ExprTokenKind | null = null;
	const groupStack: ('call' | 'paren' | 'bracket')[] = [];

	for (const tok of tokens) {
		if (tok.kind === 'INVALID_OP') {
			const isAssignOp = tok.value === '<-' || tok.value === '←' || tok.value === ':=';
			issues.push({
				line: lineIdx,
				startCol: exprStartCol + tok.start,
				endCol: exprStartCol + tok.end,
				message: isAssignOp
					? `Operator penugasan '${tok.value}' tidak boleh digunakan dalam ekspresi atau kondisi; gunakan '==' untuk perbandingan.`
					: tok.value === '!'
						? "Operator '!' bukan operator negasi pseudocode Tel-U; gunakan kata kunci 'not'."
						: `Operator atau simbol '${tok.value}' tidak valid dalam ekspresi.`,
				severity: 'error',
				code: isAssignOp ? 'assignment-in-expression' : 'invalid-expression',
			});
			return;
		}

		if (expectDotIdent) {
			if (tok.kind === 'IDENT') {
				expectDotIdent = false;
				expect = 'operator';
				prevKind = 'IDENT';
				continue;
			}
			issues.push({
				line: lineIdx,
				startCol: exprStartCol + tok.start,
				endCol: exprStartCol + tok.end,
				message: "Nama field yang valid harus mengikuti tanda '.'.",
				severity: 'error',
				code: 'invalid-expression',
			});
			return;
		}

		if (expect === 'operand') {
			if (tok.kind === 'OPERAND' || tok.kind === 'IDENT') {
				expect = 'operator';
			} else if (tok.kind === 'SIGN_OP' || tok.kind === 'UNARY_KW') {
				// Unary prefix `+`, `-`, `not`
				expect = 'operand';
			} else if (tok.kind === 'LPAREN') {
				groupStack.push('paren');
				expect = 'operand';
			} else if (tok.kind === 'RPAREN') {
				if (
					groupStack.length > 0 &&
					groupStack[groupStack.length - 1] === 'call' &&
					prevKind === 'LPAREN'
				) {
					groupStack.pop();
					expect = 'operator';
				} else if (groupStack.length === 0) {
					return; // unmatched `)` already reported by checkLineDelimiters
				} else {
					issues.push({
						line: lineIdx,
						startCol: exprStartCol + tok.start,
						endCol: exprStartCol + tok.end,
						message:
							prevKind === 'LPAREN'
								? "Tanda kurung '()' tidak boleh kosong dalam ekspresi."
								: "Ekspresi tidak lengkap sebelum tanda ')' (operand hilang setelah operator atau koma).",
						severity: 'error',
						code: 'invalid-expression',
					});
					return;
				}
			} else if (tok.kind === 'RBRACKET') {
				if (
					groupStack.length > 0 &&
					groupStack[groupStack.length - 1] === 'bracket' &&
					prevKind === 'LBRACKET'
				) {
					// Empty `[]` already reported by checkLineDelimiters as `empty-subscript`
					groupStack.pop();
					expect = 'operator';
				} else if (groupStack.length === 0) {
					return; // unmatched `]` already reported by checkLineDelimiters
				} else {
					issues.push({
						line: lineIdx,
						startCol: exprStartCol + tok.start,
						endCol: exprStartCol + tok.end,
						message: "Indeks array tidak lengkap sebelum tanda ']'.",
						severity: 'error',
						code: 'invalid-expression',
					});
					return;
				}
			} else if (tok.kind === 'BIN_OP') {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + tok.start,
					endCol: exprStartCol + tok.end,
					message: `Operator '${tok.value}' tidak memiliki operand di sebelah kirinya (operator beruntun atau di awal ekspresi).`,
					severity: 'error',
					code: 'invalid-expression',
				});
				return;
			} else if (tok.kind === 'COMMA') {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + tok.start,
					endCol: exprStartCol + tok.end,
					message: "Operand hilang sebelum tanda ','.",
					severity: 'error',
					code: 'invalid-expression',
				});
				return;
			} else if (tok.kind === 'LBRACKET') {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + tok.start,
					endCol: exprStartCol + tok.end,
					message: "Tanda '[' tidak boleh muncul tanpa nama array di depannya.",
					severity: 'error',
					code: 'invalid-expression',
				});
				return;
			} else if (tok.kind === 'DOT') {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + tok.start,
					endCol: exprStartCol + tok.end,
					message: "Tanda '.' tidak memiliki variabel atau angka di sebelah kirinya.",
					severity: 'error',
					code: 'invalid-expression',
				});
				return;
			}
		} else {
			// expect === 'operator'
			if (tok.kind === 'BIN_OP' || tok.kind === 'SIGN_OP') {
				expect = 'operand';
			} else if (tok.kind === 'LPAREN') {
				if (prevKind === 'IDENT') {
					groupStack.push('call');
					expect = 'operand';
				} else {
					issues.push({
						line: lineIdx,
						startCol: exprStartCol + tok.start,
						endCol: exprStartCol + tok.end,
						message: "Operator hilang sebelum tanda '('.",
						severity: 'error',
						code: 'invalid-expression',
					});
					return;
				}
			} else if (tok.kind === 'LBRACKET') {
				groupStack.push('bracket');
				expect = 'operand';
			} else if (tok.kind === 'DOT') {
				expectDotIdent = true;
			} else if (tok.kind === 'RPAREN') {
				if (
					groupStack.length > 0 &&
					(groupStack[groupStack.length - 1] === 'paren' ||
						groupStack[groupStack.length - 1] === 'call')
				) {
					groupStack.pop();
				}
				expect = 'operator';
			} else if (tok.kind === 'RBRACKET') {
				if (groupStack.length > 0 && groupStack[groupStack.length - 1] === 'bracket') {
					groupStack.pop();
				}
				expect = 'operator';
			} else if (tok.kind === 'COMMA') {
				if (groupStack.length === 0 || groupStack[groupStack.length - 1] === 'paren') {
					issues.push({
						line: lineIdx,
						startCol: exprStartCol + tok.start,
						endCol: exprStartCol + tok.end,
						message: "Tanda ',' tidak valid di luar pemanggilan fungsi atau indeks array.",
						severity: 'error',
						code: 'invalid-expression',
					});
					return;
				}
				expect = 'operand';
			} else {
				issues.push({
					line: lineIdx,
					startCol: exprStartCol + tok.start,
					endCol: exprStartCol + tok.end,
					message: `Operator hilang sebelum '${tok.value}'.`,
					severity: 'error',
					code: 'invalid-expression',
				});
				return;
			}
		}
		prevKind = tok.kind;
	}

	const lastTok = tokens[tokens.length - 1];
	if (expectDotIdent) {
		issues.push({
			line: lineIdx,
			startCol: exprStartCol + lastTok.start,
			endCol: exprStartCol + lastTok.end,
			message: "Nama field belum dituliskan setelah tanda '.'.",
			severity: 'error',
			code: 'invalid-expression',
		});
		return;
	}

	if (
		expect === 'operand' &&
		prevKind !== 'LPAREN' &&
		prevKind !== 'LBRACKET' &&
		!(skipEndTrailingOp && hasTrailingOperator(exprWithLiterals))
	) {
		issues.push({
			line: lineIdx,
			startCol: exprStartCol + lastTok.start,
			endCol: exprStartCol + lastTok.end,
			message: 'Ekspresi tidak lengkap di akhir bagian ini.',
			severity: 'error',
			code: 'invalid-expression',
		});
	}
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
	const headerStart = /^(procedure|function)\s+[A-Za-z_]\w*\b/i.exec(firstTrimmed);
	if (!headerStart) {
		return undefined;
	}
	const isFunc = headerStart[1].toLowerCase() === 'function';

	// If a function header already has `-> <type>` on line 0, do not swallow subsequent lines
	// (e.g. `function f(a : integer -> integer` inside `kamus` followed by `hasil : integer`).
	if (isFunc && /(?:->|→)\s*\S/.test(firstTrimmed)) {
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

	const isBoundaryLine = (line: string): boolean =>
		/^(?:kamus|algoritma|program|procedure|function|endprogram|endprocedure|endfunction|constant|const|type)\b/i.test(
			line
		);

	const looksLikeParamLine = (line: string): boolean =>
		/^(?:(?:in\/out|in|out)\s+)?[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:/i.test(line);

	const hasHeaderTerminatorAhead = (fromIdx: number): boolean => {
		for (let k = fromIdx + 1; k < maskedLines.length; k++) {
			const t = maskedLines[k].trim();
			if (!t) {
				continue;
			}
			if (isBoundaryLine(t)) {
				return false;
			}
			if (/(?:->|→)/.test(t) || t.includes(')')) {
				return true;
			}
			if (!looksLikeParamLine(t) && !t.endsWith(',')) {
				return false;
			}
		}
		return false;
	};

	let balance = countParens(firstTrimmed);
	let hasArrow = /(?:->|→)/.test(firstTrimmed);
	let seenOpenParen = firstTrimmed.includes('(');
	const startsOpen =
		balance > 0 ||
		firstTrimmed.endsWith(',') ||
		(isFunc && !hasArrow && !firstTrimmed.includes('(') && firstTrimmed.includes(':'));

	let peekContinuation = false;
	if (!startsOpen && isFunc && !hasArrow) {
		for (let k = startLineIdx + 1; k < maskedLines.length; k++) {
			const t = maskedLines[k].trim();
			if (!t) {
				continue;
			}
			if (!isBoundaryLine(t)) {
				if (/^(?:->|→)/.test(t)) {
					peekContinuation = true;
				} else if (
					!firstTrimmed.includes('(') &&
					!firstTrimmed.includes(')') &&
					looksLikeParamLine(t) &&
					hasHeaderTerminatorAhead(startLineIdx)
				) {
					peekContinuation = true;
				}
			}
			break;
		}
	}

	if (!startsOpen && !peekContinuation) {
		return undefined;
	}

	const parts: string[] = [firstTrimmed];
	let lastPartIdx = startLineIdx;
	for (let j = startLineIdx + 1; j < maskedLines.length; j++) {
		const nextTrimmed = maskedLines[j].trim();
		if (!nextTrimmed) {
			continue;
		}
		if (isBoundaryLine(nextTrimmed)) {
			break;
		}
		parts.push(nextTrimmed);
		lastPartIdx = j;
		if (nextTrimmed.includes('(')) {
			seenOpenParen = true;
		}
		balance += countParens(nextTrimmed);
		if (/(?:->|→)/.test(nextTrimmed)) {
			hasArrow = true;
		}
		if (isFunc && /(?:->|→)\s*\S/.test(nextTrimmed)) {
			return { joined: parts.join(' '), endLineIdx: j };
		}
		if (balance <= 0 && (!isFunc || hasArrow)) {
			if (!nextTrimmed.endsWith(',')) {
				return { joined: parts.join(' '), endLineIdx: j };
			}
		}
		if (balance <= 0 && isFunc && !hasArrow) {
			if (nextTrimmed.endsWith(',')) {
				continue;
			}
			let continueToNext = false;
			for (let k = j + 1; k < maskedLines.length; k++) {
				const t = maskedLines[k].trim();
				if (!t) {
					continue;
				}
				if (!isBoundaryLine(t)) {
					if (/^(?:->|→)/.test(t)) {
						continueToNext = true;
					} else if (!seenOpenParen && looksLikeParamLine(t) && hasHeaderTerminatorAhead(j)) {
						continueToNext = true;
					}
				}
				break;
			}
			if (!continueToNext) {
				return { joined: parts.join(' '), endLineIdx: j };
			}
		}
	}
	return parts.length > 1 ? { joined: parts.join(' '), endLineIdx: lastPartIdx } : undefined;
}

/**
 * Finds the top-level assignment operator (`<-`, `←`, or standalone `=`) on a comment/string-masked line,
 * prioritizing `<-`/`←` over `=` and ignoring comparison operators (`==`, `!=`, `<=`, `>=`) or operators
 * nested inside `(...)` or `[...]`.
 */
function findAssignmentOperator(
	maskedLine: string
): { index: number; len: number; op: '<-' | '←' | '=' } | undefined {
	let parenDepth = 0;
	let bracketDepth = 0;
	let eqMatch: { index: number; len: number; op: '=' } | undefined;

	for (let i = 0; i < maskedLine.length; i++) {
		const ch = maskedLine[i];
		const next = maskedLine[i + 1];
		if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (parenDepth === 0 && bracketDepth === 0) {
			if (ch === '<' && next === '-') {
				return { index: i, len: 2, op: '<-' };
			}
			if (ch === '←') {
				return { index: i, len: 1, op: '←' };
			}
			if (
				!eqMatch &&
				ch === '=' &&
				next !== '=' &&
				(i === 0 || !/[=!<>]/.test(maskedLine[i - 1]))
			) {
				eqMatch = { index: i, len: 1, op: '=' };
			}
		}
	}

	return eqMatch;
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
	const knownTypes = collectDeclaredTypeNames(maskedLines);
	const declaredProcedures = collectDeclaredProcedureNames(maskedLines);
	const allSubprograms = collectAllSubprogramNames(maskedLines);
	let scopeDeclared = new Set<string>();
	let currentSection: 'top' | 'kamus' | 'algoritma' = 'top';
	let currentUnit: 'none' | 'program' | 'procedure' | 'function' = 'none';
	let sawKamusInProgram = false;
	let sawAlgoritmaInUnit = false;
	let reportedMissingAlgoritma = false;
	let activeStruct: { name: string; line: number; col: number; fields: Set<string> } | null = null;

	for (let lineIdx = 0; lineIdx < maskedLines.length; lineIdx++) {
		const rawLine = maskedLines[lineIdx];
		const trimmed = rawLine.trim();
		if (!trimmed) {
			continue;
		}

		const firstCol = rawLine.search(/\S/);
		const lower = trimmed.toLowerCase();

		if (activeStruct) {
			const escapesStruct =
				/^(?:program|procedure|function)\s+[A-Za-z_]\w*(?:\s*\(|$)/i.test(trimmed) ||
				/^(?:kamus|algoritma|endprogram|endprocedure|endfunction)\b(?!\s*:)/i.test(trimmed) ||
				/^type\s+[A-Za-z_]\w*(?:\s*[:<]|$)/i.test(trimmed) ||
				/^(?:constant|const)\s+[A-Za-z_]\w*\s*:/i.test(trimmed);

			if (escapesStruct) {
				issues.push({
					line: activeStruct.line,
					startCol: activeStruct.col,
					endCol: activeStruct.col + 'type'.length,
					message: `Deklarasi struct '${activeStruct.name}' belum ditutup dengan '>'.`,
					severity: 'error',
					code: 'unclosed-struct',
				});
				activeStruct = null;
			} else {
				checkLineDelimiters(rawLine, lineIdx, issues);
				const closeIdx = trimmed.indexOf('>');
				if (closeIdx !== -1) {
					const beforeClose = trimmed.slice(0, closeIdx).trim();
					const afterClose = trimmed.slice(closeIdx + 1).trim();
					if (beforeClose) {
						validateStructFieldText(
							beforeClose,
							lineIdx,
							firstCol,
							activeStruct.fields,
							knownTypes,
							issues,
							mode
						);
					}
					if (afterClose) {
						issues.push({
							line: lineIdx,
							startCol: firstCol + closeIdx + 1,
							endCol: rawLine.length,
							message: "Teks tidak terduga setelah penutup struct '>'.",
							severity: 'error',
							code: 'invalid-struct-field',
						});
					}
					activeStruct = null;
					continue;
				}
				validateStructFieldText(
					trimmed,
					lineIdx,
					firstCol,
					activeStruct.fields,
					knownTypes,
					issues,
					mode
				);
				continue;
			}
		}

		// Handle multi-line `procedure`/`function` headers before single-line delimiter validation
		const multilineHeader = collectMultilineSubprogramHeader(maskedLines, lineIdx);
		const effectiveTrimmed = multilineHeader ? multilineHeader.joined : trimmed;
		if (multilineHeader) {
			checkLineDelimiters(multilineHeader.joined, lineIdx, issues);
		} else {
			checkLineDelimiters(rawLine, lineIdx, issues);
		}

		if (currentSection !== 'algoritma' && (trimmed === '>' || /^>\s*/.test(trimmed))) {
			issues.push({
				line: lineIdx,
				startCol: firstCol,
				endCol: firstCol + 1,
				message: "Penutup struct '>' tidak memiliki pembuka '<' yang sesuai.",
				severity: 'error',
				code: 'unexpected-struct-close',
			});
			continue;
		}

		if (/^type\b/i.test(trimmed)) {
			const structStartMatch = /^type\s+([A-Za-z_]\w*)\s*:?\s*<\s*(.*)$/i.exec(trimmed);
			if (structStartMatch) {
				const structName = structStartMatch[1];
				knownTypes.add(structName.toLowerCase());
				const rest = structStartMatch[2];
				const restCol = firstCol + (trimmed.length - rest.length);
				const fields = new Set<string>();
				const closeIdx = rest.indexOf('>');
				if (closeIdx !== -1) {
					const inside = rest.slice(0, closeIdx).trim();
					const afterClose = rest.slice(closeIdx + 1).trim();
					if (inside) {
						validateStructFieldText(inside, lineIdx, restCol, fields, knownTypes, issues, mode);
					}
					if (afterClose) {
						issues.push({
							line: lineIdx,
							startCol: restCol + closeIdx + 1,
							endCol: rawLine.length,
							message: "Teks tidak terduga setelah penutup struct '>'.",
							severity: 'error',
							code: 'invalid-type-declaration',
						});
					}
				} else {
					activeStruct = { name: structName, line: lineIdx, col: firstCol, fields };
					if (rest.trim()) {
						validateStructFieldText(rest, lineIdx, restCol, fields, knownTypes, issues, mode);
					}
				}
				continue;
			}

			const typeAliasMatch = /^type\s+([A-Za-z_]\w*)\s*:\s*(.+)$/i.exec(trimmed);
			if (typeAliasMatch) {
				const aliasName = typeAliasMatch[1];
				const targetType = typeAliasMatch[2].trim();
				knownTypes.add(aliasName.toLowerCase());
				if (targetType.includes('>')) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Deklarasi struct tidak memiliki pembuka '<' sebelum '>'.",
						severity: 'error',
						code: 'invalid-type-declaration',
					});
				} else {
					const typeCheck = validateTeluTypeExpr(targetType, knownTypes, mode);
					if (!typeCheck.ok) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: typeCheck.message,
							severity: 'error',
							code:
								typeCheck.code === 'unknown-type' || typeCheck.code === 'non-standard-type'
									? typeCheck.code
									: 'invalid-type-declaration',
						});
					}
				}
				continue;
			}

			issues.push({
				line: lineIdx,
				startCol: firstCol,
				endCol: rawLine.length,
				message: trimmed.includes('>')
					? "Deklarasi struct tidak memiliki pembuka '<' sebelum '>'."
					: "Deklarasi 'type' tidak lengkap; gunakan 'type <Nama> < ... >' untuk struct atau 'type <Nama> : <tipe>' untuk alias/array.",
				severity: 'error',
				code: 'invalid-type-declaration',
			});
			continue;
		}

		const constDeclMatch = /^(?:constant|const)\b/i.exec(trimmed);
		if (constDeclMatch) {
			const constParts =
				/^(?:constant|const)\s+([A-Za-z_]\w*)(?:\s*:\s*([^=]+))?\s*=\s*(.*)$/i.exec(trimmed);
			if (!constParts) {
				const fallbackName = /^(?:constant|const)\s+([A-Za-z_]\w*)\b/i.exec(trimmed);
				if (fallbackName) {
					if (currentUnit === 'none') {
						globalDeclared.add(fallbackName[1]);
					} else {
						scopeDeclared.add(fallbackName[1]);
					}
				}
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message:
						"Format deklarasi konstanta harus 'constant <NAMA> : <tipe> = <nilai>' atau 'const <NAMA> = <nilai>'.",
					severity: mode === 'strict' ? 'error' : 'warning',
					code: 'invalid-declaration',
				});
				continue;
			}

			const constName = constParts[1];
			const constType = constParts[2]?.trim();
			if (currentUnit === 'none') {
				globalDeclared.add(constName);
			} else {
				scopeDeclared.add(constName);
			}

			if (constType !== undefined) {
				const typeCheck = validateTeluTypeExpr(constType, knownTypes, mode);
				if (!typeCheck.ok) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: typeCheck.message,
						severity: mode === 'strict' ? 'error' : 'warning',
						code:
							typeCheck.code === 'unknown-type' || typeCheck.code === 'non-standard-type'
								? typeCheck.code
								: 'invalid-declaration',
					});
				}
			}

			const eqIdx = rawLine.indexOf('=');
			const rhsWithLiterals = commentStrippedLines[lineIdx].slice(eqIdx + 1);
			if (!rhsWithLiterals.trim()) {
				issues.push({
					line: lineIdx,
					startCol: eqIdx,
					endCol: rawLine.length,
					message: "Nilai konstanta setelah '=' belum dituliskan.",
					severity: 'error',
					code: 'invalid-declaration',
				});
			} else {
				checkExpressionIdentifiers(
					rawLine.slice(eqIdx + 1),
					eqIdx + 1,
					lineIdx,
					new Set<string>([...globalDeclared, ...scopeDeclared]),
					allSubprograms,
					issues,
					new Set<string>()
				);
				checkExpressionSyntax(rhsWithLiterals, eqIdx + 1, lineIdx, issues, false);
			}
			continue;
		}

		const validateFunctionHeader = (
			headerText: string,
			checkReturnTypeValidity: boolean
		): void => {
			const nameMatch = /^function\s+([A-Za-z_]\w*)(.*)$/i.exec(headerText);
			if (!nameMatch) {
				issues.push({
					line: lineIdx,
					startCol: firstCol,
					endCol: rawLine.length,
					message:
						"Deklarasi 'function' tidak valid; gunakan format 'function <Nama>(<parameter>) -> <tipe>'.",
					severity: 'error',
					code: 'invalid-function-header',
				});
				return;
			}

			const rest = nameMatch[2].trim();
			const arrowMatch = /(?:->|→)/.exec(rest);
			if (arrowMatch) {
				const paramPart = rest.slice(0, arrowMatch.index).trim();
				const returnPart = rest.slice(arrowMatch.index + arrowMatch[0].length).trim();
				const hasValidParams =
					paramPart === '' ||
					(paramPart.startsWith('(') &&
						paramPart.endsWith(')') &&
						!paramPart.slice(1, -1).includes('(') &&
						!paramPart.slice(1, -1).includes(')'));

				if (!hasValidParams) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message:
							"Format daftar parameter pada header 'function' tidak valid (periksa tanda kurung '(...)').",
						severity: 'error',
						code: 'invalid-function-header',
					});
				}
				if (!returnPart) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message:
							"Deklarasi 'function' wajib mencantumkan tipe kembalian dengan '-> <tipe>'.",
						severity: 'error',
						code: 'missing-return-type',
					});
				} else if (checkReturnTypeValidity) {
					const retCheck = validateTeluTypeExpr(returnPart, knownTypes, mode);
					if (!retCheck.ok) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: retCheck.message,
							severity: mode === 'strict' ? 'error' : 'warning',
							code: retCheck.code,
						});
					}
				}
				return;
			}

			// No `->` / `→` arrow present at all
			issues.push({
				line: lineIdx,
				startCol: firstCol,
				endCol: rawLine.length,
				message:
					"Deklarasi 'function' wajib mencantumkan tipe kembalian dengan '-> <tipe>'.",
				severity: 'error',
				code: 'missing-return-type',
			});
		};

		if (currentSection === 'kamus' && /^(procedure|function)\s+[A-Za-z_]\w*/i.test(effectiveTrimmed)) {
			if (/^function\b/i.test(effectiveTrimmed)) {
				validateFunctionHeader(effectiveTrimmed, false);
			}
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
				if (kw === 'function') {
					validateFunctionHeader(effectiveTrimmed, true);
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
						const typeCheck = validateTeluTypeExpr(varMatch[2], knownTypes, mode);
						if (!typeCheck.ok) {
							const colonRel = segTrimmed.indexOf(':');
							const typeOffset =
								colonRel !== -1
									? colonRel + 1 + segTrimmed.slice(colonRel + 1).search(/\S/)
									: 0;
							issues.push({
								line: lineIdx,
								startCol: absStart + Math.max(0, typeOffset),
								endCol: absEnd,
								message: typeCheck.message,
								severity: mode === 'strict' ? 'error' : 'warning',
								code:
									typeCheck.code === 'unknown-type' || typeCheck.code === 'non-standard-type'
										? typeCheck.code
										: 'invalid-declaration',
							});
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
				const kwEndCol = firstCol + (elseIfMatch ? elseIfMatch[0].length : 0);
				const thenRel = /\bthen\b/i.exec(rawLine.slice(kwEndCol));
				const condText = thenRel
					? commentStrippedLines[lineIdx].slice(kwEndCol, kwEndCol + thenRel.index)
					: '';
				if (thenRel && !condText.trim()) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: `Percabangan '${kwLabel}' harus memiliki kondisi sebelum 'then'.`,
						severity: 'error',
						code: 'missing-condition',
					});
				} else if (thenRel && hasTrailingOperator(condText)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'then'.",
						severity: 'error',
						code: 'trailing-operator',
					});
				} else if (thenRel) {
					checkExpressionSyntax(condText, kwEndCol, lineIdx, issues, true);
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
				const kwEndCol = firstCol + 'if'.length;
				const thenRel = /\bthen\b/i.exec(rawLine.slice(kwEndCol));
				const condText = thenRel
					? commentStrippedLines[lineIdx].slice(kwEndCol, kwEndCol + thenRel.index)
					: '';
				if (thenRel && !condText.trim()) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Percabangan 'if' harus memiliki kondisi sebelum 'then'.",
						severity: 'error',
						code: 'missing-condition',
					});
				} else if (thenRel && hasTrailingOperator(condText)) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'then'.",
						severity: 'error',
						code: 'trailing-operator',
					});
				} else if (thenRel) {
					checkExpressionSyntax(condText, kwEndCol, lineIdx, issues, true);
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
					const kwEndCol = firstCol + 'while'.length;
					const doRel = /\bdo\b/i.exec(rawLine.slice(kwEndCol));
					const condText = doRel
						? commentStrippedLines[lineIdx].slice(kwEndCol, kwEndCol + doRel.index)
						: '';
					if (doRel && !condText.trim()) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: "Perulangan 'while' harus memiliki kondisi sebelum 'do'.",
							severity: 'error',
							code: 'missing-condition',
						});
					} else if (doRel && hasTrailingOperator(condText)) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: "Ekspresi kondisi tidak lengkap: operator di akhir kondisi sebelum 'do'.",
							severity: 'error',
							code: 'trailing-operator',
						});
					} else if (doRel) {
						checkExpressionSyntax(condText, kwEndCol, lineIdx, issues, true);
					}
				} else {
					const forParts = /^for\s+[A-Za-z_]\w*\s*(?:<-|←|=)\s*(\S.*?)\s+\bto\b\s+(\S.*?)\s+\bdo\b/i.exec(
						headerWithLiterals
					);
					if (!forParts) {
						issues.push({
							line: lineIdx,
							startCol: firstCol,
							endCol: rawLine.length,
							message: "Format perulangan 'for' harus 'for <var> <- <awal> to <akhir> do'.",
							severity: 'error',
							code: 'invalid-for-header',
						});
					} else {
						const startIdx = commentStrippedLines[lineIdx].indexOf(forParts[1], firstCol);
						const endIdx = commentStrippedLines[lineIdx].indexOf(
							forParts[2],
							Math.max(firstCol, startIdx + forParts[1].length)
						);
						checkExpressionSyntax(forParts[1], Math.max(firstCol, startIdx), lineIdx, issues, false);
						checkExpressionSyntax(forParts[2], Math.max(firstCol, endIdx), lineIdx, issues, false);
					}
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

			// `until` without condition (or invalid condition expression)
			if (/^until\b/i.test(trimmed)) {
				const untilEndCol = firstCol + 'until'.length;
				const untilRest = commentStrippedLines[lineIdx].slice(untilEndCol);
				if (!untilRest.trim()) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: rawLine.length,
						message: "Perulangan 'repeat ... until' harus memiliki kondisi setelah 'until'.",
						severity: 'error',
						code: 'missing-condition',
					});
				} else {
					checkExpressionSyntax(untilRest, untilEndCol, lineIdx, issues, true);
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

			const isReturnStmt = /^return\b/i.test(trimmed);
			const isIoStmt = /^(?:input|output|read|write|print|scan)\s*\(/i.test(trimmed);
			const assignOp =
				!isConditionHeader &&
				!isForHeader &&
				!isControlCloserOrKeyword &&
				!isReturnStmt &&
				!isIoStmt
					? findAssignmentOperator(rawLine)
					: undefined;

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
			} else if (isReturnStmt) {
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
				const retEndCol = firstCol + 'return'.length;
				const retExpr = commentStrippedLines[lineIdx].slice(retEndCol);
				if (retExpr.trim()) {
					checkExpressionSyntax(retExpr, retEndCol, lineIdx, issues, true);
				}
			} else if (isIoStmt) {
				checkExpressionIdentifiers(
					rawLine,
					0,
					lineIdx,
					scopeDeclared,
					allSubprograms,
					issues,
					reportedUndeclared
				);
				checkExpressionSyntax(
					commentStrippedLines[lineIdx].slice(firstCol),
					firstCol,
					lineIdx,
					issues,
					true
				);
			} else if (assignOp) {
				const arrowIdx = assignOp.index;
				const arrowLen = assignOp.len;
				const lhsMasked = rawLine.slice(0, arrowIdx).trim();
				const rhsMasked = rawLine.slice(arrowIdx + arrowLen);
				const rhsWithLiterals = commentStrippedLines[lineIdx].slice(arrowIdx + arrowLen);
				const rhsLit = rhsWithLiterals.trim();

				const validLhsBase = extractValidLhsBase(lhsMasked);
				if (!validLhsBase) {
					issues.push({
						line: lineIdx,
						startCol: firstCol,
						endCol: Math.max(firstCol + 1, arrowIdx),
						message: `Sisi kiri operator '${assignOp.op}' harus berupa nama variabel, elemen array, atau field struct.`,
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
					// Check any index expressions inside LHS like `T[k] <- 1` or `T[i + ] = 1`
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
						checkExpressionSyntax(
							commentStrippedLines[lineIdx].slice(firstCol, arrowIdx),
							firstCol,
							lineIdx,
							issues,
							false
						);
					}
				}

				if (!rhsLit) {
					issues.push({
						line: lineIdx,
						startCol: arrowIdx,
						endCol: arrowIdx + arrowLen,
						message: `Nilai di sebelah kanan operator '${assignOp.op}' belum dituliskan.`,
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
					checkExpressionSyntax(
						rhsWithLiterals,
						arrowIdx + arrowLen,
						lineIdx,
						issues,
						true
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
						checkExpressionSyntax(
							commentStrippedLines[lineIdx].slice(firstCol),
							firstCol,
							lineIdx,
							issues,
							true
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
					checkExpressionSyntax(
						commentStrippedLines[lineIdx].slice(firstCol),
						firstCol,
						lineIdx,
						issues,
						true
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

	if (activeStruct) {
		issues.push({
			line: activeStruct.line,
			startCol: activeStruct.col,
			endCol: activeStruct.col + 'type'.length,
			message: `Deklarasi struct '${activeStruct.name}' belum ditutup dengan '>'.`,
			severity: 'error',
			code: 'unclosed-struct',
		});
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
