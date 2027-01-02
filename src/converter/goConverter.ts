import { mapBasicTypeToGo, mapExpressionOperatorsToGo } from '../rules/teluSyntax';

/** Go reserved keywords and imported `fmt` package that cannot be used verbatim as user identifiers */
const GO_RESERVED_IDENTS = new Set<string>([
	'break',
	'case',
	'chan',
	'const',
	'continue',
	'default',
	'defer',
	'else',
	'fallthrough',
	'for',
	'func',
	'go',
	'goto',
	'if',
	'import',
	'interface',
	'map',
	'package',
	'range',
	'return',
	'select',
	'struct',
	'switch',
	'type',
	'var',
	'fmt',
	'math',
	'main',
	'init',
]);

/** Renames Go reserved keywords / imported packages (e.g. `range` -> `range_`), using `renameMap` to avoid collisions with existing identifiers like `math_` */
export function sanitizeGoIdent(name: string, renameMap?: ReadonlyMap<string, string>): string {
	const mapped = renameMap?.get(name);
	if (mapped !== undefined) {
		return mapped;
	}
	return GO_RESERVED_IDENTS.has(name) ? `${name}_` : name;
}

/** Sanitizes Go reserved identifiers across a code expression without touching string/char literals */
function sanitizeGoIdentifiersInExpr(expr: string, renameMap?: ReadonlyMap<string, string>): string {
	return transformOutsideLiterals(expr, (span) =>
		span.replace(/\b([A-Za-z_]\w*)\b/g, (id) => sanitizeGoIdent(id, renameMap))
	);
}

/** Builds a collision-free rename map for Go reserved identifiers present in source code (e.g. `math` + `math_` -> `math__`, `math_`) and tracks all occupied identifiers */
function buildIdentRenameInfo(rawLines: readonly string[]): {
	renameMap: Map<string, string>;
	usedIdents: Set<string>;
} {
	const allIdents = new Set<string>();
	let inBlockComment: BlockCommentKind | null = null;

	for (const original of rawLines) {
		let lineForCode = original;
		if (inBlockComment) {
			const closeToken = inBlockComment === '{' ? '}' : '*/';
			const closeIdx = original.indexOf(closeToken);
			if (closeIdx === -1) {
				continue;
			}
			inBlockComment = null;
			lineForCode = original.slice(closeIdx + closeToken.length);
		}
		const split = splitCodeAndComment(lineForCode);
		if (split.opensBlockComment) {
			inBlockComment = split.opensBlockComment;
		}
		if (!split.code) {
			continue;
		}
		transformOutsideLiterals(split.code, (span) => {
			const re = /\b([A-Za-z_]\w*)\b/g;
			let m: RegExpExecArray | null;
			while ((m = re.exec(span)) !== null) {
				allIdents.add(m[1]);
			}
			return span;
		});
	}

	const usedIdents = new Set<string>(allIdents);
	const renameMap = new Map<string, string>();
	for (const id of allIdents) {
		if (GO_RESERVED_IDENTS.has(id)) {
			let candidate = `${id}_`;
			while (usedIdents.has(candidate) || GO_RESERVED_IDENTS.has(candidate)) {
				candidate += '_';
			}
			renameMap.set(id, candidate);
			usedIdents.add(candidate);
		}
	}
	return { renameMap, usedIdents };
}

const MAX_CONST_POW_EXP = 62n;
const MAX_CONST_INT_ABS = (1n << 62n) - 1n;

type ConstToken =
	| { kind: 'INT'; value: string }
	| { kind: 'FLOAT'; value: string }
	| { kind: 'IDENT'; value: string }
	| { kind: 'OP'; value: string };

function tokenizeConstExpr(expr: string): ConstToken[] | undefined {
	const tokens: ConstToken[] = [];
	let i = 0;
	while (i < expr.length) {
		const ch = expr[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (/\d/.test(ch) || (ch === '.' && /\d/.test(expr[i + 1] ?? ''))) {
			const start = i;
			if (ch === '.') {
				i++;
				while (i < expr.length && /\d/.test(expr[i])) {
					i++;
				}
				const expMatch = /^[eE][+-]?\d+/.exec(expr.slice(i));
				if (expMatch) {
					i += expMatch[0].length;
				}
				tokens.push({ kind: 'FLOAT', value: expr.slice(start, i) });
				continue;
			}
			while (i < expr.length && /\d/.test(expr[i])) {
				i++;
			}
			if (expr[i] === '.' && /\d/.test(expr[i + 1] ?? '')) {
				i++;
				while (i < expr.length && /\d/.test(expr[i])) {
					i++;
				}
				const expMatch = /^[eE][+-]?\d+/.exec(expr.slice(i));
				if (expMatch) {
					i += expMatch[0].length;
				}
				tokens.push({ kind: 'FLOAT', value: expr.slice(start, i) });
			} else {
				const expMatch = /^[eE][+-]?\d+/.exec(expr.slice(i));
				if (expMatch) {
					i += expMatch[0].length;
					tokens.push({ kind: 'FLOAT', value: expr.slice(start, i) });
				} else {
					tokens.push({ kind: 'INT', value: expr.slice(start, i) });
				}
			}
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			const start = i;
			while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) {
				i++;
			}
			const word = expr.slice(start, i);
			const lower = word.toLowerCase();
			if (lower === 'div' || lower === 'mod') {
				tokens.push({ kind: 'OP', value: lower });
			} else {
				tokens.push({ kind: 'IDENT', value: word });
			}
			continue;
		}
		if ('+-*/%^()'.includes(ch)) {
			tokens.push({ kind: 'OP', value: ch });
			i++;
			continue;
		}
		return undefined;
	}
	return tokens;
}

/** Evaluates a compile-time constant integer expression (supporting `^`, `div`, `mod`, `+`, `-`, `*`, `()`, `int(...)`/`integer(...)`, and known constants) */
function tryEvalConstantIntExpr(
	expr: string,
	constIntValues: ReadonlyMap<string, bigint>,
	constRealValues?: ReadonlyMap<string, number>
): bigint | undefined {
	const tokens = tokenizeConstExpr(expr.trim());
	if (!tokens || tokens.length === 0) {
		return undefined;
	}
	let pos = 0;

	const inBounds = (v: bigint): bigint | undefined =>
		v >= -MAX_CONST_INT_ABS && v <= MAX_CONST_INT_ABS ? v : undefined;

	const parseAddSub = (): bigint | undefined => {
		let left = parseMul();
		if (left === undefined) {
			return undefined;
		}
		while (pos < tokens.length && tokens[pos].kind === 'OP' && (tokens[pos].value === '+' || tokens[pos].value === '-')) {
			const op = tokens[pos++].value;
			const right = parseMul();
			if (right === undefined) {
				return undefined;
			}
			left = inBounds(op === '+' ? left + right : left - right);
			if (left === undefined) {
				return undefined;
			}
		}
		return left;
	};

	const parseMul = (): bigint | undefined => {
		let left = parseUnary();
		if (left === undefined) {
			return undefined;
		}
		while (
			pos < tokens.length &&
			tokens[pos].kind === 'OP' &&
			(tokens[pos].value === '*' || tokens[pos].value === 'div' || tokens[pos].value === 'mod' || tokens[pos].value === '%')
		) {
			const op = tokens[pos++].value;
			const right = parseUnary();
			if (right === undefined) {
				return undefined;
			}
			if (op === '*') {
				left = inBounds(left * right);
			} else if (op === 'div') {
				if (right === 0n) {
					return undefined;
				}
				left = inBounds(left / right);
			} else {
				if (right === 0n) {
					return undefined;
				}
				left = inBounds(left % right);
			}
			if (left === undefined) {
				return undefined;
			}
		}
		return left;
	};

	const parseUnary = (): bigint | undefined => {
		if (pos < tokens.length && tokens[pos].kind === 'OP' && (tokens[pos].value === '+' || tokens[pos].value === '-')) {
			const op = tokens[pos++].value;
			const val = parseUnary();
			if (val === undefined) {
				return undefined;
			}
			return inBounds(op === '-' ? -val : val);
		}
		return parsePow();
	};

	const parsePow = (): bigint | undefined => {
		const base = parseAtom();
		if (base === undefined) {
			return undefined;
		}
		if (pos < tokens.length && tokens[pos].kind === 'OP' && tokens[pos].value === '^') {
			pos++;
			const exp = parseUnary();
			if (exp === undefined || exp < 0n || exp > MAX_CONST_POW_EXP) {
				return undefined;
			}
			let result = 1n;
			let b = base;
			let e = exp;
			while (e > 0n) {
				if ((e & 1n) === 1n) {
					const next = inBounds(result * b);
					if (next === undefined) {
						return undefined;
					}
					result = next;
				}
				e >>= 1n;
				if (e > 0n) {
					const nextB = inBounds(b * b);
					if (nextB === undefined) {
						return undefined;
					}
					b = nextB;
				}
			}
			return result;
		}
		return base;
	};

	const parseAtom = (): bigint | undefined => {
		if (pos >= tokens.length) {
			return undefined;
		}
		const tok = tokens[pos];
		if (tok.kind === 'INT') {
			pos++;
			return inBounds(BigInt(tok.value));
		}
		if (tok.kind === 'IDENT') {
			const lower = tok.value.toLowerCase();
			if (
				(lower === 'int' || lower === 'integer') &&
				pos + 1 < tokens.length &&
				tokens[pos + 1].kind === 'OP' &&
				tokens[pos + 1].value === '('
			) {
				pos += 2;
				let depth = 1;
				const innerStart = pos;
				while (pos < tokens.length && depth > 0) {
					if (tokens[pos].kind === 'OP' && tokens[pos].value === '(') {
						depth++;
					} else if (tokens[pos].kind === 'OP' && tokens[pos].value === ')') {
						depth--;
					}
					pos++;
				}
				if (depth !== 0) {
					return undefined;
				}
				const innerExpr = tokens
					.slice(innerStart, pos - 1)
					.map((t) => t.value)
					.join(' ');
				const realVal = tryEvalConstantRealExpr(innerExpr, constIntValues, constRealValues);
				if (realVal === undefined || !Number.isFinite(realVal) || Math.abs(realVal) > Number.MAX_SAFE_INTEGER) {
					return undefined;
				}
				const trunc = Math.trunc(realVal);
				return inBounds(BigInt(Object.is(trunc, -0) ? 0 : trunc));
			}
			pos++;
			return constIntValues.get(tok.value);
		}
		if (tok.kind === 'OP' && tok.value === '(') {
			pos++;
			const inner = parseAddSub();
			if (inner === undefined || pos >= tokens.length || tokens[pos].kind !== 'OP' || tokens[pos].value !== ')') {
				return undefined;
			}
			pos++;
			return inner;
		}
		return undefined;
	};

	const result = parseAddSub();
	return pos === tokens.length ? result : undefined;
}

/** Evaluates a compile-time constant real expression when all operands are static literals/constants */
function tryEvalConstantRealExpr(
	expr: string,
	constIntValues: ReadonlyMap<string, bigint>,
	constRealValues?: ReadonlyMap<string, number>
): number | undefined {
	const tokens = tokenizeConstExpr(expr.trim());
	if (!tokens || tokens.length === 0) {
		return undefined;
	}
	let pos = 0;

	const parseAddSub = (): number | undefined => {
		let left = parseMul();
		if (left === undefined) {
			return undefined;
		}
		while (pos < tokens.length && tokens[pos].kind === 'OP' && (tokens[pos].value === '+' || tokens[pos].value === '-')) {
			const op = tokens[pos++].value;
			const right = parseMul();
			if (right === undefined) {
				return undefined;
			}
			left = op === '+' ? left + right : left - right;
			if (!Number.isFinite(left)) {
				return undefined;
			}
		}
		return left;
	};

	const parseMul = (): number | undefined => {
		const first = parseUnary();
		if (first === undefined) {
			return undefined;
		}
		let left: number = first;
		while (
			pos < tokens.length &&
			tokens[pos].kind === 'OP' &&
			(tokens[pos].value === '*' ||
				tokens[pos].value === '/' ||
				tokens[pos].value === 'div' ||
				tokens[pos].value === 'mod' ||
				tokens[pos].value === '%')
		) {
			const op = tokens[pos++].value;
			const right = parseUnary();
			if (right === undefined) {
				return undefined;
			}
			if (op === '*') {
				left = left * right;
			} else if (op === '/') {
				if (right === 0) {
					return undefined;
				}
				left = left / right;
			} else if (op === 'div') {
				if (right === 0 || !Number.isInteger(left) || !Number.isInteger(right)) {
					return undefined;
				}
				const q = Math.trunc(left / right);
				left = Object.is(q, -0) ? 0 : q;
			} else {
				if (right === 0 || !Number.isInteger(left) || !Number.isInteger(right)) {
					return undefined;
				}
				const rem = left % right;
				left = Object.is(rem, -0) ? 0 : rem;
			}
			if (!Number.isFinite(left)) {
				return undefined;
			}
		}
		return left;
	};

	const parseUnary = (): number | undefined => {
		if (pos < tokens.length && tokens[pos].kind === 'OP' && (tokens[pos].value === '+' || tokens[pos].value === '-')) {
			const op = tokens[pos++].value;
			const val = parseUnary();
			if (val === undefined) {
				return undefined;
			}
			return op === '-' ? -val : val;
		}
		return parsePow();
	};

	const parsePow = (): number | undefined => {
		const base = parseAtom();
		if (base === undefined) {
			return undefined;
		}
		if (pos < tokens.length && tokens[pos].kind === 'OP' && tokens[pos].value === '^') {
			pos++;
			const exp = parseUnary();
			if (exp === undefined) {
				return undefined;
			}
			const val = Math.pow(base, exp);
			return Number.isFinite(val) ? val : undefined;
		}
		return base;
	};

	const parseAtom = (): number | undefined => {
		if (pos >= tokens.length) {
			return undefined;
		}
		const tok = tokens[pos];
		if (tok.kind === 'INT' || tok.kind === 'FLOAT') {
			pos++;
			const num = Number(tok.value);
			return Number.isFinite(num) ? num : undefined;
		}
		if (tok.kind === 'IDENT') {
			const lower = tok.value.toLowerCase();
			if (
				(lower === 'int' ||
					lower === 'integer' ||
					lower === 'real' ||
					lower === 'float64' ||
					lower === 'float32') &&
				pos + 1 < tokens.length &&
				tokens[pos + 1].kind === 'OP' &&
				tokens[pos + 1].value === '('
			) {
				pos += 2;
				const innerVal = parseAddSub();
				if (innerVal === undefined || pos >= tokens.length || tokens[pos].kind !== 'OP' || tokens[pos].value !== ')') {
					return undefined;
				}
				pos++;
				if (lower === 'int' || lower === 'integer') {
					const trunc = Math.trunc(innerVal);
					return Object.is(trunc, -0) ? 0 : trunc;
				}
				return innerVal;
			}
			pos++;
			const rv = constRealValues?.get(tok.value);
			if (rv !== undefined) {
				return rv;
			}
			const bi = constIntValues.get(tok.value);
			return bi !== undefined ? Number(bi) : undefined;
		}
		if (tok.kind === 'OP' && tok.value === '(') {
			pos++;
			const inner = parseAddSub();
			if (inner === undefined || pos >= tokens.length || tokens[pos].kind !== 'OP' || tokens[pos].value !== ')') {
				return undefined;
			}
			pos++;
			return inner;
		}
		return undefined;
	};

	const result = parseAddSub();
	return pos === tokens.length && result !== undefined && Number.isFinite(result) ? result : undefined;
}

interface ParsedParam {
	readonly names: string[];
	readonly rawType: string;
	readonly goType: string;
	readonly isPointer: boolean;
}

interface ProcedureMeta {
	readonly pointerParamIndices: Set<number>;
}

interface SubprogramMetadata {
	readonly procMetaMap: Map<string, ProcedureMeta>;
	readonly funcReturnTypes: Map<string, string>;
	readonly subprogramParamTypes: Map<string, string[]>;
}

/**
 * Applies `transform` only to code spans outside `"..."` and `'...'` literals,
 * preserving string and char literal contents verbatim.
 */
function transformOutsideLiterals(text: string, transform: (codeSpan: string) => string): string {
	let result = '';
	let codeStart = 0;
	let i = 0;
	let quote: '"' | "'" | null = null;

	while (i < text.length) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\' && i + 1 < text.length) {
				i += 2;
				continue;
			}
			if (ch === quote) {
				result += text.slice(codeStart, i + 1);
				codeStart = i + 1;
				quote = null;
			}
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			if (i > codeStart) {
				result += transform(text.slice(codeStart, i));
			}
			codeStart = i;
			quote = ch;
		}
		i++;
	}

	if (codeStart < text.length) {
		const tail = text.slice(codeStart);
		result += quote ? tail : transform(tail);
	}
	return result;
}

type BlockCommentKind = '{' | '/*';

interface SplitCommentResult {
	readonly code: string;
	readonly trailingComment: string;
	readonly opensBlockComment: BlockCommentKind | null;
}

/**
 * Separates Tel-U `{ ... }`, `/* ... *\/`, and `// ...` comments from the code portion
 * of a line while ignoring comment markers inside `"..."` and `'...'` literals.
 */
function splitCodeAndComment(line: string): SplitCommentResult {
	let code = '';
	const comments: string[] = [];
	let i = 0;
	let quote: '"' | "'" | null = null;

	while (i < line.length) {
		const ch = line[i];
		const next = line[i + 1];

		if (quote) {
			code += ch;
			if (ch === '\\' && next) {
				code += next;
				i += 2;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			i++;
			continue;
		}

		if (ch === '"' || ch === "'") {
			quote = ch;
			code += ch;
			i++;
			continue;
		}

		if (ch === '/' && next === '/') {
			const rest = line.slice(i + 2).trim();
			comments.push(rest ? `// ${rest}` : '//');
			return {
				code: code.trim(),
				trailingComment: comments.join(' '),
				opensBlockComment: null,
			};
		}

		if (ch === '{') {
			const closeIdx = line.indexOf('}', i + 1);
			if (closeIdx === -1) {
				const inner = line.slice(i + 1).trim();
				if (inner) {
					comments.push(`// ${inner}`);
				}
				return {
					code: code.trim(),
					trailingComment: comments.join(' '),
					opensBlockComment: '{',
				};
			}
			const inner = line.slice(i + 1, closeIdx).trim();
			if (inner) {
				comments.push(`// ${inner}`);
			}
			i = closeIdx + 1;
			continue;
		}

		if (ch === '/' && next === '*') {
			const closeIdx = line.indexOf('*/', i + 2);
			if (closeIdx === -1) {
				const inner = line.slice(i + 2).trim();
				if (inner) {
					comments.push(`// ${inner}`);
				}
				return {
					code: code.trim(),
					trailingComment: comments.join(' '),
					opensBlockComment: '/*',
				};
			}
			const inner = line.slice(i + 2, closeIdx).trim();
			if (inner) {
				comments.push(`// ${inner}`);
			}
			i = closeIdx + 2;
			continue;
		}

		code += ch;
		i++;
	}

	return {
		code: code.trim(),
		trailingComment: comments.join(' '),
		opensBlockComment: null,
	};
}

/** Converts a single array range dimension `start..end` into a Go bracket size `[N]` */
function convertArrayDimToGo(
	dim: string,
	renameMap?: ReadonlyMap<string, string>,
	constIntValues?: ReadonlyMap<string, bigint>
): string {
	const rangeMatch = /^([^.\]]+?)\s*\.\.\s*(.+)$/.exec(dim.trim());
	if (!rangeMatch) {
		return `[${dim.trim()}]`;
	}
	const startExpr = rangeMatch[1].trim();
	const endExpr = rangeMatch[2].trim();

	const startNum = Number(startExpr);
	const endNum = Number(endExpr);
	if (Number.isInteger(startNum) && Number.isInteger(endNum)) {
		// Allocate endNum + 1 slots for >=1-based arrays so 1..endNum indexing stays in bounds
		const size = startNum >= 1 ? endNum + 1 : endNum - startNum + 1;
		return `[${size}]`;
	}

	// Static constant expression bounds containing `^` (e.g. `1..2 ^ 3` -> `[9]`)
	if (endExpr.includes('^') || startExpr.includes('^')) {
		const startFold = tryEvalConstantIntExpr(startExpr, constIntValues ?? new Map());
		const endFold = tryEvalConstantIntExpr(endExpr, constIntValues ?? new Map());
		if (startFold !== undefined && endFold !== undefined) {
			const size = startFold >= 1n ? endFold + 1n : endFold - startFold + 1n;
			return `[${size.toString()}]`;
		}
	}

	// Common Alpro 2 pattern: `0..NMAX-1` -> `[NMAX]`
	const zeroBasedMinusOne = /^([A-Za-z_]\w*)\s*-\s*1$/.exec(endExpr);
	if (startExpr === '0' && zeroBasedMinusOne) {
		return `[${sanitizeGoIdent(zeroBasedMinusOne[1], renameMap)}]`;
	}

	// Common 0-based and 1-based inclusive symbolic patterns: `0..N` or `1..N` -> `[N + 1]`
	if (startExpr === '0' || startExpr === '1') {
		return `[${sanitizeGoIdentifiersInExpr(endExpr, renameMap)} + 1]`;
	}

	return `[${sanitizeGoIdentifiersInExpr(endExpr, renameMap)}]`;
}

/**
 * Converts comma-separated multi-dimensional array indexing outside quotes and function calls
 * using a unified delimiter stack so `M[i,j]` inside parentheses is also converted:
 * - `(M[1,1] + M[2,2]) * 2` -> `(M[1][1] + M[2][2]) * 2`
 * - `dua(M[1,1])` -> `dua(M[1][1])`
 * - `M[f(a, b), j]` -> `M[f(a, b)][j]`
 */
function convertMultiDimIndexing(expr: string): string {
	let result = '';
	const stack: ('(' | '[')[] = [];
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i];
		if (quote) {
			result += ch;
			if (ch === '\\' && i + 1 < expr.length) {
				result += expr[i + 1];
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			result += ch;
		} else if (ch === '(' || ch === '[') {
			stack.push(ch);
			result += ch;
		} else if (ch === ')') {
			if (stack[stack.length - 1] === '(') {
				stack.pop();
			}
			result += ch;
		} else if (ch === ']') {
			if (stack[stack.length - 1] === '[') {
				stack.pop();
			}
			result += ch;
		} else if (ch === ',' && stack[stack.length - 1] === '[') {
			result = result.trimEnd() + '][';
			while (i + 1 < expr.length && expr[i + 1] === ' ') {
				i++;
			}
		} else {
			result += ch;
		}
	}
	return result;
}

/** Counts top-level commas inside an index list (ignoring commas inside `(...)` and quotes) */
function countTopLevelCommas(indexContent: string): number {
	let commas = 0;
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < indexContent.length; i++) {
		const ch = indexContent[i];
		if (quote) {
			if (ch === '\\' && i + 1 < indexContent.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
			commas++;
		}
	}
	return commas;
}

/**
 * Converts a Tel-U type expression (basic type, 1D/multi-D array, or custom type) to Go syntax.
 * Examples:
 * - `integer` -> `int`
 * - `array [0..NMAX-1] of integer` -> `[NMAX]int`
 * - `array [1..10] of integer` -> `[11]int` (preserves 1-based indexing safely in Go)
 * - `array [1..3, 1..3] of integer` -> `[4][4]int`
 */
export function convertTeluTypeToGo(
	rawType: string,
	renameMap?: ReadonlyMap<string, string>,
	constIntValues?: ReadonlyMap<string, bigint>
): string {
	const trimmed = rawType.trim();
	const arrayMatch = /^array\s*\[\s*([^\]]+)\s*\]\s*of\s+(.+)$/i.exec(trimmed);
	if (arrayMatch) {
		const dims = arrayMatch[1]
			.split(',')
			.map((d) => convertArrayDimToGo(d, renameMap, constIntValues))
			.join('');
		const elemType = convertTeluTypeToGo(arrayMatch[2].trim(), renameMap, constIntValues);
		return `${dims}${elemType}`;
	}

	const mapped = mapBasicTypeToGo(trimmed);
	return mapped === trimmed ? sanitizeGoIdent(mapped, renameMap) : mapped;
}

/** Converts a Tel-U expression (conditions, arithmetic, boolean ops, 2D indexing) to Go without touching literals */
export function convertExpressionToGo(expr: string, renameMap?: ReadonlyMap<string, string>): string {
	const indexed = convertMultiDimIndexing(expr.trim());
	return transformOutsideLiterals(indexed, (span) => {
		const opsMapped = mapExpressionOperatorsToGo(span);
		// Convert standalone `=` inside condition expressions to `==` (preserve `==`, `!=`, `<=`, `>=`)
		const eqMapped = opsMapped.replace(/(?<![=!<>])=(?!=)/g, '==');
		return eqMapped.replace(/\b([A-Za-z_]\w*)\b/g, (id) => sanitizeGoIdent(id, renameMap));
	});
}

/** Parses procedure/function parameter list into typed Go parameter groups */
function parseSubprogramParams(
	paramText: string,
	isProcedure: boolean,
	renameMap?: ReadonlyMap<string, string>,
	constIntValues?: ReadonlyMap<string, bigint>
): ParsedParam[] {
	const trimmed = paramText.trim();
	if (!trimmed) {
		return [];
	}

	const result: ParsedParam[] = [];
	const groupRegex =
		/(?:(in\/out|in|out)\s+)?([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*([^,;]+(?:array\s*\[[^\]]+\]\s*of\s+[^,;]+)?)/gi;

	let activeMode: 'in' | 'out' | 'in/out' = 'in';
	let match: RegExpExecArray | null;

	while ((match = groupRegex.exec(trimmed)) !== null) {
		if (match[1]) {
			activeMode = match[1].toLowerCase() as 'in' | 'out' | 'in/out';
		}
		const names = match[2]
			.split(',')
			.map((n) => n.trim())
			.filter(Boolean);
		const rawType = match[3].trim();
		const goType = convertTeluTypeToGo(rawType, renameMap, constIntValues);
		const isPointer = isProcedure && (activeMode === 'in/out' || activeMode === 'out');

		result.push({ names, rawType, goType, isPointer });
	}

	return result;
}

function formatGoParams(params: ParsedParam[], renameMap?: ReadonlyMap<string, string>): string {
	return params
		.map(
			(p) =>
				`${p.names.map((n) => sanitizeGoIdent(n, renameMap)).join(', ')} ${p.isPointer ? '*' : ''}${p.goType}`
		)
		.join(', ');
}

function splitTopLevelArgs(argString: string): string[] {
	const args: string[] = [];
	let current = '';
	let depth = 0;
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < argString.length; i++) {
		const ch = argString[i];
		if (quote) {
			current += ch;
			if (ch === '\\' && i + 1 < argString.length) {
				current += argString[i + 1];
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === '(' || ch === '[') {
			depth++;
			current += ch;
			continue;
		}
		if (ch === ')' || ch === ']') {
			depth = Math.max(0, depth - 1);
			current += ch;
			continue;
		}
		if (ch === ',' && depth === 0) {
			if (current.trim()) {
				args.push(current.trim());
			}
			current = '';
			continue;
		}
		current += ch;
	}
	if (current.trim()) {
		args.push(current.trim());
	}
	return args;
}

/**
 * Dereferences scalar pointer parameters inside a procedure body (`param` -> `*param`),
 * wrapping as `(*param)` right after `*` or `/` so `2*x` becomes `2*(*x)` and `10/x` never forms `/*`.
 * Leaves array indexing (`arr[i]`) and struct field access (`rec.field`) intact since Go auto-dereferences those.
 */
function applyPointerDereference(expr: string, pointerParams: ReadonlySet<string>): string {
	if (pointerParams.size === 0) {
		return expr;
	}
	return transformOutsideLiterals(expr, (span) => {
		let result = span;
		for (const param of pointerParams) {
			const re = new RegExp(`(?<!\\.|&)\\b${param}\\b(?!\\s*[\\[.])`, 'g');
			result = result.replace(re, (_match, offset: number, str: string) => {
				const prev = offset > 0 ? str[offset - 1] : '';
				return prev === '*' || prev === '/' ? `(*${param})` : `*${param}`;
			});
		}
		return result;
	});
}

/**
 * Splits a valid Tel-U assignment statement (`lhs <- rhs`, `lhs ← rhs`, or relaxed `lhs = rhs`)
 * supporting arbitrary balanced bracket nesting on LHS (e.g. `T[T[T[1]]] <- 9`, `T [1] <- 5`).
 */
function splitValidAssignment(stmt: string): { lhs: string; rhs: string } | undefined {
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: '"' | "'" | null = null;
	let opIdx = -1;
	let opLen = 0;

	for (let i = 0; i < stmt.length; i++) {
		const ch = stmt[i];
		const next = stmt[i + 1];
		if (quote) {
			if (ch === '\\' && next) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (parenDepth === 0 && bracketDepth === 0) {
			if (ch === '<' && next === '-') {
				opIdx = i;
				opLen = 2;
				break;
			}
			if (ch === '←') {
				opIdx = i;
				opLen = 1;
				break;
			}
			if (ch === '=' && next !== '=' && (i === 0 || !/[=!<>]/.test(stmt[i - 1]))) {
				opIdx = i;
				opLen = 1;
				break;
			}
		}
	}

	if (opIdx <= 0) {
		return undefined;
	}
	const lhs = stmt.slice(0, opIdx).trim();
	const rhs = stmt.slice(opIdx + opLen).trim();
	if (!lhs || !rhs) {
		return undefined;
	}

	// Validate LHS is `ident` followed by any balanced `[...]` (optional space before `[`) or `.field`
	const headMatch = /^([A-Za-z_]\w*)/.exec(lhs);
	if (!headMatch) {
		return undefined;
	}
	let idx = headMatch[1].length;
	while (idx < lhs.length) {
		let j = idx;
		while (j < lhs.length && /\s/.test(lhs[j])) {
			j++;
		}
		if (j < lhs.length && lhs[j] === '[') {
			let depth = 0;
			let k = j;
			let q: '"' | "'" | null = null;
			for (; k < lhs.length; k++) {
				const ch = lhs[k];
				if (q) {
					if (ch === '\\' && k + 1 < lhs.length) {
						k++;
						continue;
					}
					if (ch === q) {
						q = null;
					}
					continue;
				}
				if (ch === '"' || ch === "'") {
					q = ch;
				} else if (ch === '[') {
					depth++;
				} else if (ch === ']') {
					depth--;
					if (depth === 0) {
						break;
					}
				}
			}
			if (depth !== 0) {
				return undefined;
			}
			idx = k + 1;
			continue;
		}
		if (lhs[idx] === '.') {
			const fm = /^\.([A-Za-z_]\w*)/.exec(lhs.slice(idx));
			if (!fm) {
				return undefined;
			}
			idx += fm[0].length;
			continue;
		}
		return undefined;
	}

	return { lhs, rhs };
}

/** Counts net `(` minus `)` outside string/char literals */
function countParenBalance(code: string): number {
	let balance = 0;
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if (quote) {
			if (ch === '\\' && i + 1 < code.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '(') {
			balance++;
		} else if (ch === ')') {
			balance--;
		}
	}
	return balance;
}

interface JoinedHeaderResult {
	readonly header: string;
	readonly endIdx: number;
	readonly trailingComment: string;
	readonly inBlockComment: BlockCommentKind | null;
}

/**
 * Joins a multi-line `procedure` or `function` header whose parameter `(...)` spans multiple lines
 * and/or whose `function` return arrow (`->` / `→`) appears on the immediately following non-empty line.
 */
function joinMultilineSubprogramHeader(
	lines: readonly string[],
	startIdx: number,
	firstCode: string,
	firstTrailingComment: string,
	initialBlockComment: BlockCommentKind | null
): JoinedHeaderResult | undefined {
	const headerStart = /^(procedure|function)\s+[A-Za-z_]\w*\b/i.exec(firstCode);
	if (!headerStart) {
		return undefined;
	}
	const isFunc = headerStart[1].toLowerCase() === 'function';
	const isBoundaryCode = (code: string): boolean =>
		/^(?:kamus|algoritma|program|procedure|function|endprogram|endprocedure|endfunction)\b/i.test(
			code
		);

	const peekNextArrowLine = (
		fromIdx: number,
		startBlockComment: BlockCommentKind | null
	): {
		code: string;
		trailingComment: string;
		endIdx: number;
		blockComment: BlockCommentKind | null;
	} | undefined => {
		let blk = startBlockComment;
		for (let k = fromIdx + 1; k < lines.length; k++) {
			let text = lines[k];
			if (blk) {
				const closeToken = blk === '{' ? '}' : '*/';
				const closeIdx = text.indexOf(closeToken);
				if (closeIdx === -1) {
					continue;
				}
				blk = null;
				text = text.slice(closeIdx + closeToken.length);
			}
			const split = splitCodeAndComment(text);
			if (split.opensBlockComment) {
				blk = split.opensBlockComment;
			}
			if (!split.code) {
				continue;
			}
			if (!isBoundaryCode(split.code) && /^(?:->|→)/.test(split.code)) {
				return {
					code: split.code,
					trailingComment: split.trailingComment,
					endIdx: k,
					blockComment: blk,
				};
			}
			return undefined;
		}
		return undefined;
	};

	let balance = countParenBalance(firstCode);
	const parts: string[] = [firstCode];
	let comment = firstTrailingComment;
	let blockComment = initialBlockComment;

	if (balance <= 0) {
		// Single-line parameter list (or no parens), check if `-> <type>` / `→ <type>` sits on the next line
		if (isFunc && !/(?:->|→)/.test(firstCode)) {
			const nextArrow = peekNextArrowLine(startIdx, initialBlockComment);
			if (nextArrow) {
				parts.push(nextArrow.code);
				if (nextArrow.trailingComment && !comment) {
					comment = nextArrow.trailingComment;
				}
				return {
					header: parts.join(' '),
					endIdx: nextArrow.endIdx,
					trailingComment: comment,
					inBlockComment: nextArrow.blockComment,
				};
			}
		}
		return undefined;
	}

	if (!/^(?:procedure|function)\s+[A-Za-z_]\w*\s*\(/i.test(firstCode)) {
		return undefined;
	}

	for (let j = startIdx + 1; j < lines.length; j++) {
		let activeText = lines[j];
		if (blockComment) {
			const closeToken = blockComment === '{' ? '}' : '*/';
			const closeIdx = activeText.indexOf(closeToken);
			if (closeIdx === -1) {
				continue;
			}
			blockComment = null;
			activeText = activeText.slice(closeIdx + closeToken.length);
		}

		const { code, trailingComment, opensBlockComment } = splitCodeAndComment(activeText);
		if (opensBlockComment) {
			blockComment = opensBlockComment;
		}
		if (!code) {
			continue;
		}
		if (isBoundaryCode(code)) {
			return undefined;
		}

		parts.push(code);
		if (trailingComment && !comment) {
			comment = trailingComment;
		}
		balance += countParenBalance(code);
		if (balance <= 0) {
			let endIdx = j;
			let joined = parts.join(' ');
			if (isFunc && !/(?:->|→)/.test(joined)) {
				const nextArrow = peekNextArrowLine(j, blockComment);
				if (nextArrow) {
					parts.push(nextArrow.code);
					joined = parts.join(' ');
					endIdx = nextArrow.endIdx;
					blockComment = nextArrow.blockComment;
					if (nextArrow.trailingComment && !comment) {
						comment = nextArrow.trailingComment;
					}
				}
			}
			return { header: joined, endIdx, trailingComment: comment, inBlockComment: blockComment };
		}
	}
	return undefined;
}

/** Parses one or more Tel-U struct field declarations (handling trailing `,` / `;` and inline groups) */
function parseStructFields(rawText: string): { names: string; rawType: string }[] | undefined {
	const cleaned = rawText.trim().replace(/[,;]\s*$/, '').trim();
	if (!cleaned) {
		return [];
	}

	// Split by `;` outside `[...]`
	const semiSegments: string[] = [];
	let cur = '';
	let bracketDepth = 0;
	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i];
		if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (ch === ';' && bracketDepth === 0) {
			if (cur.trim()) {
				semiSegments.push(cur.trim());
			}
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (cur.trim()) {
		semiSegments.push(cur.trim());
	}

	const fields: { names: string; rawType: string }[] = [];
	// Within each `;` segment, also split comma-separated field groups like `x : real, y : real`
	const groupRegex =
		/([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*([^;]+?)(?=(?:\s*,\s*[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:)|$)/g;

	for (const seg of semiSegments) {
		const segClean = seg.replace(/[,;]\s*$/, '').trim();
		if (!segClean) {
			continue;
		}
		let matched = false;
		let m: RegExpExecArray | null;
		groupRegex.lastIndex = 0;
		while ((m = groupRegex.exec(segClean)) !== null) {
			matched = true;
			fields.push({
				names: m[1].trim(),
				rawType: m[2].replace(/[,;]\s*$/, '').trim(),
			});
		}
		if (!matched) {
			return undefined;
		}
	}
	return fields;
}

/** First pass: collect procedure pointer parameter positions, parameter types, and function return types (ignoring multiline comments) */
function collectSubprogramMetadata(lines: string[]): SubprogramMetadata {
	const procMetaMap = new Map<string, ProcedureMeta>();
	const funcReturnTypes = new Map<string, string>();
	const subprogramParamTypes = new Map<string, string[]>();
	let inBlockComment: BlockCommentKind | null = null;

	for (let i = 0; i < lines.length; i++) {
		let activeText = lines[i];
		if (inBlockComment) {
			const closeToken = inBlockComment === '{' ? '}' : '*/';
			const closeIdx = activeText.indexOf(closeToken);
			if (closeIdx === -1) {
				continue;
			}
			inBlockComment = null;
			activeText = activeText.slice(closeIdx + closeToken.length);
		}

		const { code: rawCode, trailingComment, opensBlockComment } = splitCodeAndComment(activeText);
		if (opensBlockComment) {
			inBlockComment = opensBlockComment;
		}
		if (!rawCode) {
			continue;
		}

		let code = rawCode;
		const joined = joinMultilineSubprogramHeader(lines, i, rawCode, trailingComment, inBlockComment);
		if (joined) {
			code = joined.header;
			i = joined.endIdx;
			inBlockComment = joined.inBlockComment;
		}

		const procMatch = /^procedure\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?/i.exec(code);
		if (procMatch) {
			const procName = procMatch[1];
			const params = parseSubprogramParams(procMatch[2] ?? '', true);
			const pointerIndices = new Set<number>();
			const paramTypes: string[] = [];
			let idx = 0;
			for (const group of params) {
				for (let k = 0; k < group.names.length; k++) {
					if (group.isPointer) {
						pointerIndices.add(idx);
					}
					paramTypes.push(group.rawType);
					idx++;
				}
			}
			procMetaMap.set(procName, { pointerParamIndices: pointerIndices });
			subprogramParamTypes.set(procName, paramTypes);
			continue;
		}
		const funcMatch = /^function\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*(?:->|→)\s*(.+)$/i.exec(code);
		if (funcMatch) {
			const funcName = funcMatch[1];
			const params = parseSubprogramParams(funcMatch[2] ?? '', false);
			const paramTypes: string[] = [];
			for (const group of params) {
				for (let k = 0; k < group.names.length; k++) {
					paramTypes.push(group.rawType);
				}
			}
			funcReturnTypes.set(funcName, funcMatch[3].trim());
			subprogramParamTypes.set(funcName, paramTypes);
		}
	}
	return { procMetaMap, funcReturnTypes, subprogramParamTypes };
}

/** Strips outer matching parentheses while ignoring parentheses inside string/char literals */
function stripOuterParens(expr: string): string {
	let s = expr.trim();
	while (s.startsWith('(') && s.endsWith(')')) {
		let depth = 0;
		let matchesOuter = true;
		let quote: '"' | "'" | null = null;
		for (let i = 0; i < s.length; i++) {
			const ch = s[i];
			if (quote) {
				if (ch === '\\' && i + 1 < s.length) {
					i++;
					continue;
				}
				if (ch === quote) {
					quote = null;
				}
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === '(') {
				depth++;
			} else if (ch === ')') {
				depth--;
				if (depth === 0 && i < s.length - 1) {
					matchesOuter = false;
					break;
				}
			}
		}
		if (!matchesOuter || depth !== 0) {
			break;
		}
		s = s.slice(1, -1).trim();
	}
	return s;
}

/**
 * Returns the callee identifier ONLY if the entire expression is a single function call
 * `name(args)` whose opening `(` matches the final `)` (ignoring quotes).
 * Rejects compound expressions like `f() == f()`.
 */
function extractSingleCallName(expr: string): string | undefined {
	const headerMatch = /^([A-Za-z_]\w*)\s*\(/.exec(expr);
	if (!headerMatch || !expr.endsWith(')')) {
		return undefined;
	}
	const openIdx = headerMatch[0].length - 1;
	let depth = 0;
	let quote: '"' | "'" | null = null;
	for (let i = openIdx; i < expr.length; i++) {
		const ch = expr[i];
		if (quote) {
			if (ch === '\\' && i + 1 < expr.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
			if (depth === 0) {
				return i === expr.length - 1 ? headerMatch[1] : undefined;
			}
		}
	}
	return undefined;
}

/** Finds the index of the opening `[` matching the final `]` of `expr` (quote-aware) */
function findMatchingBracketStart(expr: string): number {
	const stack: number[] = [];
	let quote: '"' | "'" | null = null;
	let matchForLast = -1;
	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i];
		if (quote) {
			if (ch === '\\' && i + 1 < expr.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '[') {
			stack.push(i);
		} else if (ch === ']') {
			const openIdx = stack.pop();
			if (openIdx !== undefined && i === expr.length - 1) {
				matchForLast = openIdx;
			}
		}
	}
	return matchForLast;
}

/** Finds the last top-level `.` outside `(...)`, `[...]`, and quotes */
function findLastTopLevelDot(expr: string): number {
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: '"' | "'" | null = null;
	let lastDot = -1;
	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i];
		if (quote) {
			if (ch === '\\' && i + 1 < expr.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (ch === '.' && parenDepth === 0 && bracketDepth === 0) {
			lastDot = i;
		}
	}
	return lastDot;
}

/**
 * Splits a `depend on` case line into its label before the first top-level `:` (not `:=`)
 * and optional inline statement after `:`, preserving string/char literals and nested `()`/`[]`.
 */
function splitDependCaseLine(
	codeLine: string
): { labelPart: string; inlineStmt: string } | undefined {
	let parenDepth = 0;
	let bracketDepth = 0;
	let quote: '"' | "'" | null = null;

	for (let i = 0; i < codeLine.length; i++) {
		const ch = codeLine[i];
		if (quote) {
			if (ch === '\\' && i + 1 < codeLine.length) {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(') {
			parenDepth++;
			continue;
		}
		if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
			continue;
		}
		if (ch === '[') {
			bracketDepth++;
			continue;
		}
		if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
			continue;
		}
		if (parenDepth === 0 && bracketDepth === 0 && ch === ':' && codeLine[i + 1] !== '=') {
			const labelPart = codeLine.slice(0, i).trim();
			const inlineStmt = codeLine.slice(i + 1).trim();
			if (!labelPart) {
				return undefined;
			}
			return { labelPart, inlineStmt };
		}
	}
	return undefined;
}

/**
 * Converts a Tel-U algorithmic pseudocode document into a Go (`.go`) skeleton.
 * Unrecognized free-text lines are automatically wrapped as `// TODO: ...`.
 */
export function convertPseudocodeToGo(source: string): string {
	const rawLines = source.split(/\r?\n/);
	const { renameMap: identRenameMap, usedIdents } = buildIdentRenameInfo(rawLines);
	const sanitizeIdent = (name: string): string => sanitizeGoIdent(name, identRenameMap);
	const { procMetaMap, funcReturnTypes, subprogramParamTypes } = collectSubprogramMetadata(rawLines);

	const packageDecls: string[] = [];
	const bodyLines: string[] = [];

	let usesFmt = false;
	let usesMath = false;
	let usesReadChar = false;
	let readCharFnName = 'readChar';
	while (usedIdents.has(readCharFnName) || GO_RESERVED_IDENTS.has(readCharFnName)) {
		readCharFnName += '_';
	}
	const MATH_POW_SENTINEL = '__TELU_MATH_POW__';
	const globalConstIntValues = new Map<string, bigint>();
	const globalConstRealValues = new Map<string, number>();
	let scopeConstIntValues = new Map<string, bigint>();
	let scopeConstRealValues = new Map<string, number>();
	let inProgram = false;
	let inSubprogram = false;
	let inKamus = false;
	let inAlgoritma = false;
	let inStruct = false;
	let inBlockComment: BlockCommentKind | null = null;
	let indentLevel = 0;
	let controlStack: Array<'if' | 'while' | 'for' | 'repeat' | 'depend'> = [];
	let dependStack: Array<{ switchIndent: number; exprType?: string; inCase: boolean }> = [];
	let repeatFlagStack: string[] = [];
	const allocateRepeatFlag = (): string => {
		let idx = 0;
		while (true) {
			const candidate = idx === 0 ? 'selesai' : `selesai${idx}`;
			if (!usedIdents.has(candidate) && !repeatFlagStack.includes(candidate)) {
				repeatFlagStack.push(candidate);
				return candidate;
			}
			idx++;
		}
	};
	let activePointerParams = new Set<string>();
	let currentFunctionReturnType: string | undefined;
	const globalVarTypes = new Map<string, string>();
	let scopeVarTypes = new Map<string, string>();
	const typeAliasRawMap = new Map<string, string>();
	const structFieldTypes = new Map<string, Map<string, string>>();
	let currentStructName = '';
	let currentStructLines: string[] = [];

	const resolveTypeAlias = (rawType: string): string => {
		let cur = rawType.trim();
		const visited = new Set<string>();
		while (true) {
			const key = cur.toLowerCase();
			if (visited.has(key)) {
				break;
			}
			visited.add(key);
			const mapped = typeAliasRawMap.get(key);
			if (!mapped) {
				break;
			}
			cur = mapped;
		}
		return cur;
	};

	const recordStructFields = (structName: string, namesCsv: string, rawFieldType: string): void => {
		const key = structName.toLowerCase();
		let fieldMap = structFieldTypes.get(key);
		if (!fieldMap) {
			fieldMap = new Map<string, string>();
			structFieldTypes.set(key, fieldMap);
		}
		for (const name of namesCsv.split(',').map((n) => n.trim()).filter(Boolean)) {
			fieldMap.set(name, rawFieldType.trim());
		}
	};

	const charLiteralRegex =
		/^'(?:\\(?:[abfnrtv\\']|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{3})|[^'\\])'$/u;

	const stringLiteralRegex = /^"(?:\\.|[^"\\])*"$/;

	/** Tel-U type cast call names mapped to Go type conversions (when not shadowed by a user subprogram) */
	const TELU_CAST_TO_GO: Readonly<Record<string, string>> = {
		integer: 'int',
		real: 'float64',
		char: 'rune',
		karakter: 'rune',
		boolean: 'bool',
		logikal: 'bool',
	};

	/** Builtin cast / helper call return types recognized by numeric promotion & char I/O */
	const BUILTIN_CALL_TELU_TYPE: Readonly<Record<string, string>> = {
		int: 'integer',
		integer: 'integer',
		len: 'integer',
		float64: 'real',
		real: 'real',
		rune: 'char',
		byte: 'char',
		char: 'char',
		karakter: 'char',
		string: 'string',
		bool: 'boolean',
		boolean: 'boolean',
		logikal: 'boolean',
	};

	const normalizePrimitiveTeluType = (raw?: string): string | undefined => {
		if (!raw) {
			return undefined;
		}
		const lower = raw.trim().toLowerCase();
		if (lower === 'karakter') {
			return 'char';
		}
		if (lower === 'logikal') {
			return 'boolean';
		}
		return lower;
	};

	/** Resolves an expression's declared Tel-U type WITHOUT erasing custom type names (e.g. keeps `Bilangan` vs `integer`) */
	const resolveExprRawTeluType = (rawExpr: string): string | undefined => {
		const expr = stripOuterParens(rawExpr);
		if (!expr) {
			return undefined;
		}
		if (charLiteralRegex.test(expr)) {
			return 'char';
		}

		// Trailing field access: `m.nilai`, `T[i].nilai`, `getMhs().nilai`
		const dotIdx = findLastTopLevelDot(expr);
		if (dotIdx > 0) {
			const baseExpr = expr.slice(0, dotIdx).trim();
			const fieldName = expr.slice(dotIdx + 1).trim();
			if (/^[A-Za-z_]\w*$/.test(fieldName)) {
				const baseType = resolveExprTeluType(baseExpr);
				if (baseType) {
					const resolvedBase = resolveTypeAlias(baseType).toLowerCase();
					const fieldType = structFieldTypes.get(resolvedBase)?.get(fieldName);
					if (fieldType) {
						return fieldType.trim();
					}
				}
			}
		}

		// Trailing array indexing: `T[1]`, `M[1, 2]`, `M[1][2]`, `m.huruf[i]`
		if (expr.endsWith(']')) {
			const openIdx = findMatchingBracketStart(expr);
			if (openIdx > 0) {
				const baseExpr = expr.slice(0, openIdx).trim();
				const indexContent = expr.slice(openIdx + 1, -1);
				const consumedDims = countTopLevelCommas(indexContent) + 1;
				const baseType = resolveExprTeluType(baseExpr);
				if (baseType) {
					const resolvedBase = resolveTypeAlias(baseType);
					const arrMatch = /^array\s*\[\s*([^\]]+)\s*\]\s*of\s+(.+)$/i.exec(resolvedBase);
					if (arrMatch) {
						const dims = arrMatch[1]
							.split(',')
							.map((d) => d.trim())
							.filter(Boolean);
						if (consumedDims >= dims.length) {
							return arrMatch[2].trim();
						}
						return `array [${dims.slice(consumedDims).join(', ')}] of ${arrMatch[2].trim()}`;
					}
				}
			}
		}

		// Function call: `f()`, `ambilHuruf(x)`, or builtin cast `int(x)` / `real(x)` / `len(s)`
		const calleeName = extractSingleCallName(expr);
		if (calleeName) {
			const retType = funcReturnTypes.get(calleeName);
			if (retType) {
				return retType.trim();
			}
			if (!procMetaMap.has(calleeName)) {
				const builtinRet = BUILTIN_CALL_TELU_TYPE[calleeName.toLowerCase()];
				if (builtinRet) {
					return builtinRet;
				}
			}
			return undefined;
		}

		// Simple identifier: `c`
		if (/^[A-Za-z_]\w*$/.test(expr)) {
			const t = scopeVarTypes.get(expr) ?? globalVarTypes.get(expr);
			return t ? t.trim() : undefined;
		}

		return undefined;
	};

	const resolveExprTeluType = (rawExpr: string): string | undefined => {
		const raw = resolveExprRawTeluType(rawExpr);
		return raw ? resolveTypeAlias(raw) : undefined;
	};

	const wrapTypeCast = (typeName: string, expr: string): string => {
		const trimmedExpr = expr.trim();
		if (trimmedExpr.startsWith('(') && stripOuterParens(trimmedExpr) !== trimmedExpr) {
			return `${typeName}${trimmedExpr}`;
		}
		return `${typeName}(${trimmedExpr})`;
	};

	const wrapFloat64 = (expr: string): string => wrapTypeCast('float64', expr);

	/** Finds the first top-level `^` operator (right-associative exponentiation) outside quotes/parens/brackets */
	const findFirstTopLevelPow = (expr: string): number => {
		let parenDepth = 0;
		let bracketDepth = 0;
		let quote: '"' | "'" | null = null;
		for (let i = 0; i < expr.length; i++) {
			const ch = expr[i];
			if (quote) {
				if (ch === '\\' && i + 1 < expr.length) {
					i++;
					continue;
				}
				if (ch === quote) {
					quote = null;
				}
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === '(') {
				parenDepth++;
				continue;
			}
			if (ch === ')') {
				parenDepth = Math.max(0, parenDepth - 1);
				continue;
			}
			if (ch === '[') {
				bracketDepth++;
				continue;
			}
			if (ch === ']') {
				bracketDepth = Math.max(0, bracketDepth - 1);
				continue;
			}
			if (parenDepth === 0 && bracketDepth === 0 && ch === '^') {
				// Preserve Go bitwise AND-NOT (`&^`), only treat standalone `^` as exponentiation
				if (i > 0 && expr[i - 1] === '&') {
					continue;
				}
				return i;
			}
		}
		return -1;
	};

	const hasAnyTopLevelBinaryOp = (expr: string): boolean => {
		for (const tier of ['or', 'and', 'rel', 'add', 'mul'] as const) {
			if (findLastTopLevelBinaryOp(expr, tier)) {
				return true;
			}
		}
		return findFirstTopLevelPow(expr) !== -1;
	};

	const isIdentCh = (ch: string | undefined): boolean =>
		Boolean(ch && /[A-Za-z0-9_]/.test(ch));

	const NUMERIC_KEYWORDS_BEFORE_UNARY = new Set([
		'and',
		'or',
		'not',
		'div',
		'mod',
		'return',
		'then',
		'do',
		'to',
	]);

	/** Finds the last top-level binary operator matching the requested precedence tier */
	const findLastTopLevelBinaryOp = (
		expr: string,
		tier: 'or' | 'and' | 'rel' | 'add' | 'mul'
	): { index: number; len: number; op: string } | undefined => {
		let parenDepth = 0;
		let bracketDepth = 0;
		let quote: '"' | "'" | null = null;
		let found: { index: number; len: number; op: string } | undefined;

		for (let i = 0; i < expr.length; i++) {
			const ch = expr[i];
			if (quote) {
				if (ch === '\\' && i + 1 < expr.length) {
					i++;
					continue;
				}
				if (ch === quote) {
					quote = null;
				}
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === '(') {
				parenDepth++;
				continue;
			}
			if (ch === ')') {
				parenDepth = Math.max(0, parenDepth - 1);
				continue;
			}
			if (ch === '[') {
				bracketDepth++;
				continue;
			}
			if (ch === ']') {
				bracketDepth = Math.max(0, bracketDepth - 1);
				continue;
			}
			if (parenDepth !== 0 || bracketDepth !== 0) {
				continue;
			}

			if (tier === 'or') {
				if (
					!isIdentCh(expr[i - 1]) &&
					expr.slice(i, i + 2).toLowerCase() === 'or' &&
					!isIdentCh(expr[i + 2])
				) {
					found = { index: i, len: 2, op: 'or' };
					i += 1;
				} else if (expr.slice(i, i + 2) === '||') {
					found = { index: i, len: 2, op: '||' };
					i += 1;
				}
				continue;
			}

			if (tier === 'and') {
				if (
					!isIdentCh(expr[i - 1]) &&
					expr.slice(i, i + 3).toLowerCase() === 'and' &&
					!isIdentCh(expr[i + 3])
				) {
					found = { index: i, len: 3, op: 'and' };
					i += 2;
				} else if (expr.slice(i, i + 2) === '&&') {
					found = { index: i, len: 2, op: '&&' };
					i += 1;
				}
				continue;
			}

			if (tier === 'rel') {
				const two = expr.slice(i, i + 2);
				if (two === '==' || two === '!=' || two === '<>' || two === '<=' || two === '>=') {
					found = { index: i, len: 2, op: two };
					i += 1;
				} else if (ch === '<' || ch === '>' || ch === '=') {
					found = { index: i, len: 1, op: ch };
				}
				continue;
			}

			if (tier === 'add') {
				if (ch === '+' || ch === '-') {
					const rawBefore = expr.slice(0, i);
					if (/(?:^|[^\w.])\d+(?:\.\d+)?[eE]$/.test(rawBefore)) {
						continue; // scientific notation exponent sign (e.g. `1e-5`)
					}
					const before = rawBefore.trimEnd();
					if (!before) {
						continue; // leading unary sign
					}
					const lastCh = before[before.length - 1];
					if (lastCh === ')' || lastCh === ']' || lastCh === '"' || lastCh === "'") {
						found = { index: i, len: 1, op: ch };
					} else if (/[A-Za-z0-9_]/.test(lastCh)) {
						const wordMatch = /([A-Za-z_]\w*)$/.exec(before);
						if (!wordMatch || !NUMERIC_KEYWORDS_BEFORE_UNARY.has(wordMatch[1].toLowerCase())) {
							found = { index: i, len: 1, op: ch };
						}
					}
				}
				continue;
			}

			if (tier === 'mul') {
				if (ch === '*' || ch === '/' || ch === '%') {
					found = { index: i, len: 1, op: ch };
				} else if (
					!isIdentCh(expr[i - 1]) &&
					(expr.slice(i, i + 3).toLowerCase() === 'div' ||
						expr.slice(i, i + 3).toLowerCase() === 'mod') &&
					!isIdentCh(expr[i + 3])
				) {
					found = { index: i, len: 3, op: expr.slice(i, i + 3).toLowerCase() };
					i += 2;
				}
			}
		}

		return found;
	};

	const FLOAT_LITERAL_REGEX = /^(?:\d+\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)$/;

	const getNamedRealGoType = (rawExpr: string): string | undefined => {
		const rawT = resolveExprRawTeluType(rawExpr);
		if (!rawT || rawT.trim().toLowerCase() === 'real') {
			return undefined;
		}
		if (resolveTypeAlias(rawT).trim().toLowerCase() === 'real') {
			return convertTeluTypeToGo(rawT, identRenameMap, scopeConstIntValues);
		}
		return undefined;
	};

	/**
	 * Promotes mixed `real` (`float64`) / `integer` (`int`) expressions and real division (`/`)
	 * in Tel-U syntax so `/` preserves fractional precision (while `div`/`mod` stay integer division)
	 * and generated Go compiles cleanly. Preserves exact original spacing when no promotion is needed.
	 */
	const promoteNumericExpr = (
		rawExpr: string,
		expectedType?: string
	): {
		expr: string;
		type: 'real' | 'integer' | 'int-lit' | 'boolean' | undefined;
		realGoType?: string;
		changed: boolean;
	} => {
		const trimmed = rawExpr.trim();
		if (!trimmed) {
			return { expr: rawExpr, type: undefined, changed: false };
		}

		const resolvedExpected = expectedType ? resolveTypeAlias(expectedType) : undefined;
		const expectedLower = resolvedExpected?.toLowerCase();
		const wantReal = expectedLower === 'real';
		const wantInt = expectedLower === 'integer';
		const isNamedExpected = Boolean(
			expectedType &&
				resolvedExpected &&
				expectedType.trim().toLowerCase() !== resolvedExpected.trim().toLowerCase()
		);
		const intCastName =
			wantInt && isNamedExpected && expectedType
				? convertTeluTypeToGo(expectedType, identRenameMap, scopeConstIntValues)
				: 'int';
		const realCastName =
			wantReal && isNamedExpected && expectedType
				? convertTeluTypeToGo(expectedType, identRenameMap, scopeConstIntValues)
				: 'float64';
		const childNumericExpected = wantInt || (wantReal && isNamedExpected) ? expectedType : undefined;
		const isUntypedFloatLiteral = (s: string): boolean =>
			/^[+-]?(?:\d+\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)$/.test(stripOuterParens(s));

		const coerceRealResult = (
			exprOut: string,
			resType: 'real' | 'integer' | 'int-lit' | 'boolean' | undefined,
			resRealGoType: string | undefined,
			wasChanged: boolean
		): {
			expr: string;
			type: 'real' | 'integer' | 'int-lit' | 'boolean' | undefined;
			realGoType?: string;
			changed: boolean;
		} => {
			if (wantReal && resType === 'integer') {
				return {
					expr: wrapTypeCast(realCastName, exprOut),
					type: 'real',
					realGoType: isNamedExpected ? realCastName : undefined,
					changed: true,
				};
			}
			if (wantReal && !isNamedExpected && resType === 'real' && resRealGoType) {
				return {
					expr: wrapFloat64(exprOut),
					type: 'real',
					realGoType: undefined,
					changed: true,
				};
			}
			if (
				wantReal &&
				isNamedExpected &&
				resType === 'real' &&
				resRealGoType !== realCastName &&
				!isUntypedFloatLiteral(exprOut)
			) {
				return {
					expr: wrapTypeCast(realCastName, exprOut),
					type: 'real',
					realGoType: realCastName,
					changed: true,
				};
			}
			return {
				expr: exprOut,
				type: resType,
				realGoType: resType === 'real' ? resRealGoType : undefined,
				changed: wasChanged,
			};
		};

		// Precedence order per Tel-U Spec 4.4: or (9) -> and (8) -> not (7) -> rel (6) -> add (5) -> mul (4) -> unary +/- (3) -> ^ (2)
		for (const tier of ['or', 'and'] as const) {
			const split = findLastTopLevelBinaryOp(trimmed, tier);
			if (!split) {
				continue;
			}

			const leftRaw = trimmed.slice(0, split.index);
			const rightRaw = trimmed.slice(split.index + split.len);
			const leftTrimmed = leftRaw.trim();
			const rightTrimmed = rightRaw.trim();
			const leadSpaceLeft = leftRaw.slice(0, leftRaw.length - leftRaw.trimStart().length);
			const trailSpaceLeft = leftRaw.slice(leftRaw.trimEnd().length);
			const leadSpaceRight = rightRaw.slice(0, rightRaw.length - rightRaw.trimStart().length);
			const trailSpaceRight = rightRaw.slice(rightRaw.trimEnd().length);
			const opText = trimmed.slice(split.index, split.index + split.len);

			const l = promoteNumericExpr(leftTrimmed);
			const r = promoteNumericExpr(rightTrimmed);
			const changed = l.changed || r.changed;
			return {
				expr: changed
					? `${leadSpaceLeft}${l.expr}${trailSpaceLeft}${opText}${leadSpaceRight}${r.expr}${trailSpaceRight}`
					: trimmed,
				type: 'boolean',
				changed,
			};
		}

		// Unary `not <expr>` (Tier 7: lower precedence than relational ops, higher than `and`/`or`)
		// In Go, `!` binds tighter than `==`, `!=`, `<`, `<=`, `>`, `>=`, so wrap relational/binary operands as `not (expr)` -> `!(expr)`.
		const notMatch = /^not\b(\s+|(?=\())(.+)$/i.exec(trimmed);
		if (notMatch) {
			const innerRaw = notMatch[2].trim();
			const inner = promoteNumericExpr(innerRaw);
			const innerExpr = inner.expr;
			const isAlreadyParen =
				innerExpr.startsWith('(') &&
				innerExpr.endsWith(')') &&
				stripOuterParens(innerExpr) !== innerExpr;
			const needsParens = !isAlreadyParen && hasAnyTopLevelBinaryOp(innerExpr);
			if (needsParens) {
				return {
					expr: `${trimmed.slice(0, 3)}${notMatch[1] || ' '}(${innerExpr})`,
					type: 'boolean',
					changed: true,
				};
			}
			return {
				expr: inner.changed ? `${trimmed.slice(0, 3)}${notMatch[1]}${innerExpr}` : trimmed,
				type: 'boolean',
				changed: inner.changed,
			};
		}

		for (const tier of ['rel', 'add', 'mul'] as const) {
			const split = findLastTopLevelBinaryOp(trimmed, tier);
			if (!split) {
				continue;
			}

			const leftRaw = trimmed.slice(0, split.index);
			const rightRaw = trimmed.slice(split.index + split.len);
			const leftTrimmed = leftRaw.trim();
			const rightTrimmed = rightRaw.trim();
			const leadSpaceLeft = leftRaw.slice(0, leftRaw.length - leftRaw.trimStart().length);
			const trailSpaceLeft = leftRaw.slice(leftRaw.trimEnd().length);
			const leadSpaceRight = rightRaw.slice(0, rightRaw.length - rightRaw.trimStart().length);
			const trailSpaceRight = rightRaw.slice(rightRaw.trimEnd().length);
			const opText = trimmed.slice(split.index, split.index + split.len);

			if (split.op === 'div' || split.op === 'mod' || split.op === '%') {
				const l = promoteNumericExpr(leftTrimmed, 'integer');
				const r = promoteNumericExpr(rightTrimmed, 'integer');
				const changed = l.changed || r.changed;
				let outExpr = changed
					? `${leadSpaceLeft}${l.expr}${trailSpaceLeft}${opText}${leadSpaceRight}${r.expr}${trailSpaceRight}`
					: trimmed;
				const isTypedInt = l.type === 'integer' || r.type === 'integer';
				const resType: 'integer' | 'int-lit' =
					!isTypedInt && l.type === 'int-lit' && r.type === 'int-lit' ? 'int-lit' : 'integer';
				if (wantReal && resType === 'integer') {
					outExpr = wrapTypeCast(realCastName, outExpr);
					return {
						expr: outExpr,
						type: 'real',
						realGoType: isNamedExpected ? realCastName : undefined,
						changed: true,
					};
				}
				return { expr: outExpr, type: resType, changed };
			}

			const operandExpected = tier === 'rel' ? undefined : childNumericExpected;
			const l = promoteNumericExpr(leftTrimmed, operandExpected);
			const r = promoteNumericExpr(rightTrimmed, operandExpected);

			let lExpr = l.expr;
			let rExpr = r.expr;
			let promoted = l.changed || r.changed;
			let realDivisionPromoted = false;
			let resultRealGoType: string | undefined = l.realGoType ?? r.realGoType;

			if (l.type === 'real' && r.type === 'integer') {
				const targetReal = l.realGoType ?? (wantReal && isNamedExpected ? realCastName : 'float64');
				rExpr = wrapTypeCast(targetReal, rExpr);
				resultRealGoType = targetReal === 'float64' ? undefined : targetReal;
				promoted = true;
			} else if (l.type === 'integer' && r.type === 'real') {
				const targetReal = r.realGoType ?? (wantReal && isNamedExpected ? realCastName : 'float64');
				lExpr = wrapTypeCast(targetReal, lExpr);
				resultRealGoType = targetReal === 'float64' ? undefined : targetReal;
				promoted = true;
			} else if (
				l.type === 'real' &&
				r.type === 'real' &&
				l.realGoType !== r.realGoType &&
				!FLOAT_LITERAL_REGEX.test(lExpr) &&
				!FLOAT_LITERAL_REGEX.test(rExpr)
			) {
				const targetReal =
					wantReal && isNamedExpected
						? realCastName
						: wantReal
							? 'float64'
							: l.realGoType ?? r.realGoType ?? 'float64';
				if ((l.realGoType ?? 'float64') !== targetReal) {
					lExpr = wrapTypeCast(targetReal, lExpr);
					promoted = true;
				}
				if ((r.realGoType ?? 'float64') !== targetReal) {
					rExpr = wrapTypeCast(targetReal, rExpr);
					promoted = true;
				}
				resultRealGoType = targetReal === 'float64' ? undefined : targetReal;
			} else if (tier === 'mul' && split.op === '/' && !wantInt) {
				// In Tel-U spec, `/` is real division (unlike integer `div`).
				// Cast integer / int-lit operands BEFORE dividing so fractional precision is never lost.
				if (l.type === 'integer' && r.type === 'integer') {
					lExpr = wrapFloat64(lExpr);
					rExpr = wrapFloat64(rExpr);
					promoted = true;
					realDivisionPromoted = true;
				} else if (l.type === 'integer' && r.type === 'int-lit') {
					lExpr = wrapFloat64(lExpr);
					promoted = true;
					realDivisionPromoted = true;
				} else if (l.type === 'int-lit' && r.type === 'integer') {
					rExpr = wrapFloat64(rExpr);
					promoted = true;
					realDivisionPromoted = true;
				} else if (l.type === 'int-lit' && r.type === 'int-lit') {
					lExpr = wrapFloat64(lExpr);
					promoted = true;
					realDivisionPromoted = true;
				}
			}

			const outExpr = promoted
				? `${leadSpaceLeft}${lExpr}${trailSpaceLeft}${opText}${leadSpaceRight}${rExpr}${trailSpaceRight}`
				: trimmed;

			if (tier === 'rel') {
				return { expr: outExpr, type: 'boolean', changed: promoted };
			}

			let combinedType: 'real' | 'integer' | 'int-lit' | undefined;
			if (l.type === 'real' || r.type === 'real' || realDivisionPromoted) {
				combinedType = 'real';
			} else if (l.type === 'integer' || r.type === 'integer') {
				combinedType = 'integer';
			} else if (l.type === 'int-lit' && r.type === 'int-lit') {
				combinedType = 'int-lit';
			}

			return coerceRealResult(
				outExpr,
				combinedType,
				combinedType === 'real' ? resultRealGoType : undefined,
				promoted
			);
		}

		// Unary `+` / `-` (Tier 3: lower precedence than `^`, so `-2 ^ 2` parses as `-(2 ^ 2)`)
		if ((trimmed.startsWith('-') || trimmed.startsWith('+')) && trimmed.length > 1) {
			const sign = trimmed[0];
			const restRaw = trimmed.slice(1);
			const leadSpace = restRaw.slice(0, restRaw.length - restRaw.trimStart().length);
			const inner = promoteNumericExpr(restRaw.trim(), childNumericExpected);
			const outExpr = inner.changed ? `${sign}${leadSpace}${inner.expr}` : trimmed;
			return coerceRealResult(outExpr, inner.type, inner.realGoType, inner.changed);
		}

		// Exponentiation `a ^ b` (Tier 2: right-associative, converted to `math.Pow` instead of Go XOR)
		const powIdx = findFirstTopLevelPow(trimmed);
		if (powIdx !== -1) {
			const leftRaw = trimmed.slice(0, powIdx).trim();
			const rightRaw = trimmed.slice(powIdx + 1).trim();
			if (leftRaw && rightRaw) {
				usesMath = true;
				const l = promoteNumericExpr(leftRaw);
				const r = promoteNumericExpr(rightRaw);
				const isNativeFloat64 = (
					side: { expr: string; type: string | undefined; realGoType?: string },
					rawSide: string
				): boolean => {
					if (side.realGoType) {
						return false;
					}
					if (
						FLOAT_LITERAL_REGEX.test(side.expr) ||
						side.expr.startsWith(`${MATH_POW_SENTINEL}(`) ||
						side.expr.startsWith('float64(')
					) {
						return true;
					}
					if (side.type === 'real') {
						const rawT = resolveExprRawTeluType(rawSide);
						return Boolean(rawT && rawT.trim().toLowerCase() === 'real');
					}
					return false;
				};
				const lArg = isNativeFloat64(l, leftRaw) ? l.expr : wrapFloat64(l.expr);
				const rArg = isNativeFloat64(r, rightRaw) ? r.expr : wrapFloat64(r.expr);
				const powCall = `${MATH_POW_SENTINEL}(${lArg}, ${rArg})`;
				if (wantInt) {
					return { expr: wrapTypeCast(intCastName, powCall), type: 'integer', changed: true };
				}
				if (wantReal && isNamedExpected) {
					return {
						expr: wrapTypeCast(realCastName, powCall),
						type: 'real',
						realGoType: realCastName,
						changed: true,
					};
				}
				return { expr: powCall, type: 'real', changed: true };
			}
		}

		// Outer matching parentheses `( ... )`
		if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
			const stripped = stripOuterParens(trimmed);
			if (stripped !== trimmed) {
				// Peel exactly one pair of outer parens
				const innerRaw = trimmed.slice(1, -1);
				const inner = promoteNumericExpr(innerRaw, childNumericExpected);
				const parenExpr = inner.changed ? `(${inner.expr})` : trimmed;
				return coerceRealResult(parenExpr, inner.type, inner.realGoType, inner.changed);
			}
		}

		// Function call `fn(arg1, arg2)` or Tel-U / Go type cast `integer(pi)`, `real(n)`, `char(65)`
		const calleeName = extractSingleCallName(trimmed);
		if (calleeName) {
			const openIdx = trimmed.indexOf('(');
			const argStr = trimmed.slice(openIdx + 1, -1);
			const rawArgs = splitTopLevelArgs(argStr);
			const calleeLower = calleeName.toLowerCase();
			const isUserSubprogram = funcReturnTypes.has(calleeName) || procMetaMap.has(calleeName);
			const castTarget = !isUserSubprogram ? TELU_CAST_TO_GO[calleeLower] : undefined;
			const isIntegerOrCharCast =
				!isUserSubprogram &&
				new Set([
					'int',
					'integer',
					'int8',
					'int16',
					'int32',
					'int64',
					'uint',
					'uint8',
					'uint16',
					'uint32',
					'uint64',
					'char',
					'karakter',
					'rune',
					'byte',
				]).has(calleeLower);

			// Go rejects converting fractional untyped/typed float constants directly to int/rune (`int(3.9)` / `int(PI)`).
			// Truncate constant fractional arguments toward zero before recursing (avoids spurious `math` import too).
			if (isIntegerOrCharCast && rawArgs.length === 1) {
				const constRealArg = tryEvalConstantRealExpr(
					rawArgs[0],
					scopeConstIntValues,
					scopeConstRealValues
				);
				if (constRealArg !== undefined && Number.isFinite(constRealArg) && !Number.isInteger(constRealArg)) {
					const trunc = Math.trunc(constRealArg);
					const safeTrunc = Object.is(trunc, -0) ? 0 : trunc;
					const goCallee = castTarget ?? calleeName;
					const foldedCast = `${goCallee}(${safeTrunc})`;
					const resolved = normalizePrimitiveTeluType(resolveExprTeluType(trimmed));
					const callType: 'real' | 'integer' | 'boolean' | undefined =
						resolved === 'real'
							? 'real'
							: resolved === 'integer'
								? 'integer'
								: resolved === 'boolean'
									? 'boolean'
									: undefined;
					return coerceRealResult(foldedCast, callType, undefined, true);
				}
			}

			const calleeParamTypes = subprogramParamTypes.get(calleeName);
			let anyChanged = false;
			const newArgs = rawArgs.map((a, idx) => {
				const rawParamType = calleeParamTypes?.[idx];
				const promotedArg = promoteNumericExpr(a, rawParamType);
				if (promotedArg.changed) {
					anyChanged = true;
				}
				return promotedArg.expr;
			});
			if (castTarget) {
				anyChanged = true;
			}
			const rebuilt = anyChanged
				? `${castTarget ? `${castTarget}(` : trimmed.slice(0, openIdx + 1)}${newArgs.join(', ')})`
				: trimmed;
			const resolved = normalizePrimitiveTeluType(resolveExprTeluType(trimmed));
			const callType: 'real' | 'integer' | 'boolean' | undefined =
				resolved === 'real'
					? 'real'
					: resolved === 'integer'
						? 'integer'
						: resolved === 'boolean'
							? 'boolean'
							: undefined;
			return coerceRealResult(
				rebuilt,
				callType,
				callType === 'real' ? getNamedRealGoType(trimmed) : undefined,
				anyChanged
			);
		}

		// Field access `base.field` (e.g. `T[2 ^ 3].harga` or `M[1, 2 ^ 2].nama`) -> recurse on `base`
		const lastDotIdx = findLastTopLevelDot(trimmed);
		if (lastDotIdx > 0) {
			const basePart = trimmed.slice(0, lastDotIdx);
			const fieldPart = trimmed.slice(lastDotIdx + 1);
			if (/^[A-Za-z_]\w*$/.test(fieldPart.trim())) {
				const promotedBase = promoteNumericExpr(basePart);
				const rebuilt = promotedBase.changed
					? `${promotedBase.expr}.${fieldPart}`
					: trimmed;
				const resolved = normalizePrimitiveTeluType(resolveExprTeluType(trimmed));
				const fieldType: 'real' | 'integer' | 'boolean' | undefined =
					resolved === 'real'
						? 'real'
						: resolved === 'integer'
							? 'integer'
							: resolved === 'boolean'
								? 'boolean'
								: undefined;
				return coerceRealResult(
					rebuilt,
					fieldType,
					fieldType === 'real' ? getNamedRealGoType(trimmed) : undefined,
					promotedBase.changed
				);
			}
		}

		// Array indexing `arr[idx]` or `M[i, j]` -> promote index expressions as integers (e.g. `T[2 ^ 3]`)
		if (trimmed.endsWith(']')) {
			const openIdx = findMatchingBracketStart(trimmed);
			if (openIdx > 0) {
				const basePart = trimmed.slice(0, openIdx);
				const idxContent = trimmed.slice(openIdx + 1, -1);
				const rawIndices = splitTopLevelArgs(idxContent);
				let anyChanged = false;
				const newIndices = rawIndices.map((idxExpr) => {
					const promotedIdx = promoteNumericExpr(idxExpr, 'integer');
					if (promotedIdx.changed) {
						anyChanged = true;
					}
					return promotedIdx.expr;
				});
				const promotedBase = promoteNumericExpr(basePart);
				if (promotedBase.changed) {
					anyChanged = true;
				}
				const rebuilt = anyChanged
					? `${promotedBase.expr}[${newIndices.join(', ')}]`
					: trimmed;
				const resolved = normalizePrimitiveTeluType(resolveExprTeluType(trimmed));
				const elemType: 'real' | 'integer' | 'boolean' | undefined =
					resolved === 'real'
						? 'real'
						: resolved === 'integer'
							? 'integer'
							: resolved === 'boolean'
								? 'boolean'
								: undefined;
				return coerceRealResult(
					rebuilt,
					elemType,
					elemType === 'real' ? getNamedRealGoType(trimmed) : undefined,
					anyChanged
				);
			}
		}

		// Atomic literal / identifier / field / array element
		if (FLOAT_LITERAL_REGEX.test(trimmed)) {
			return { expr: trimmed, type: 'real', changed: false };
		}
		if (/^\d+$/.test(trimmed)) {
			return { expr: trimmed, type: 'int-lit', changed: false };
		}

		const resolved = normalizePrimitiveTeluType(resolveExprTeluType(trimmed));
		const atomType: 'real' | 'integer' | 'boolean' | undefined =
			resolved === 'real'
				? 'real'
				: resolved === 'integer'
					? 'integer'
					: resolved === 'boolean'
						? 'boolean'
						: undefined;
		return coerceRealResult(
			trimmed,
			atomType,
			atomType === 'real' ? getNamedRealGoType(trimmed) : undefined,
			false
		);
	};

	const restoreMathPowCalls = (code: string): string =>
		transformOutsideLiterals(code, (span) => span.replace(/__TELU_MATH_POW__\(/g, 'math.Pow('));

	const convertTypedExpressionToGo = (rawExpr: string, expectedType?: string): string => {
		const promoted = promoteNumericExpr(rawExpr, expectedType).expr;
		const converted = applyPointerDereference(
			convertExpressionToGo(promoted, identRenameMap),
			activePointerParams
		);
		return restoreMathPowCalls(converted);
	};

	/** Formats an addressable argument for `fmt.Scan` or `out`/`in/out` pointer parameters, converting index expressions such as `T[2 ^ 3]` */
	const formatAddressableArg = (arg: string): string => {
		const trimmedArg = arg.trim();
		if (/^[A-Za-z_]\w*$/.test(trimmedArg)) {
			const safeId = sanitizeIdent(trimmedArg);
			return activePointerParams.has(safeId) ? safeId : `&${safeId}`;
		}
		return `&${convertTypedExpressionToGo(trimmedArg)}`;
	};

	const isCharExpr = (arg: string): boolean => {
		const resolvedType = normalizePrimitiveTeluType(resolveExprTeluType(arg));
		return resolvedType === 'char';
	};

	const formatOutputArg = (arg: string): string => {
		const converted = convertTypedExpressionToGo(arg);
		if (isCharExpr(arg)) {
			return `string(${converted})`;
		}
		return converted;
	};

	/** Converts a single simple statement (assignment, I/O, return, call, or TODO fallback) */
	const emitSimpleStatement = (stmt: string): void => {
		const inputMatch = /^(?:input|read|scan)\s*\((.*)\)$/i.exec(stmt);
		if (inputMatch) {
			usesFmt = true;
			const rawArgs = splitTopLevelArgs(inputMatch[1]);
			const hasCharArg = rawArgs.some(isCharExpr);
			if (!hasCharArg) {
				const args = rawArgs.map(formatAddressableArg);
				emitLine(`${indent()}fmt.Scan(${args.join(', ')})`);
				return;
			}
			// Group contiguous non-char args into `fmt.Scan(...)`, and read char args via newline/CRLF-safe helper.
			// Single-arg `input(c)` preserves spaces (for sentence loops ending in `.`); multi-arg `input(a, b)` / `input(n, c)` skips separators.
			const skipSpaceForChar = rawArgs.length > 1;
			let idx = 0;
			while (idx < rawArgs.length) {
				if (isCharExpr(rawArgs[idx])) {
					usesReadChar = true;
					const arg = rawArgs[idx];
					const lhs = convertTypedExpressionToGo(arg);
					const rawType = resolveExprRawTeluType(arg);
					const rawLower = rawType?.trim().toLowerCase();
					const isNamedCharAlias = Boolean(
						rawType && rawLower && rawLower !== 'char' && rawLower !== 'karakter'
					);
					const callExpr = `${readCharFnName}(${skipSpaceForChar ? 'true' : 'false'})`;
					const rhs =
						isNamedCharAlias && rawType
							? wrapTypeCast(convertTeluTypeToGo(rawType, identRenameMap, scopeConstIntValues), callExpr)
							: callExpr;
					emitLine(`${indent()}${lhs} = ${rhs}`);
					idx++;
				} else {
					const nonCharGroup: string[] = [];
					while (idx < rawArgs.length && !isCharExpr(rawArgs[idx])) {
						nonCharGroup.push(formatAddressableArg(rawArgs[idx]));
						idx++;
					}
					emitLine(`${indent()}fmt.Scan(${nonCharGroup.join(', ')})`);
				}
			}
			return;
		}

		const outputMatch = /^(?:output|write|print)\s*\((.*)\)$/i.exec(stmt);
		if (outputMatch) {
			usesFmt = true;
			const args = splitTopLevelArgs(outputMatch[1]).map(formatOutputArg);
			emitLine(`${indent()}fmt.Println(${args.join(', ')})`);
			return;
		}

		const returnMatch = /^return(?:\s+(.*))?$/i.exec(stmt);
		if (returnMatch) {
			if (returnMatch[1]) {
				const val = convertTypedExpressionToGo(returnMatch[1], currentFunctionReturnType);
				emitLine(`${indent()}return ${val}`);
			} else {
				emitLine(`${indent()}return`);
			}
			return;
		}

		const assignParts = splitValidAssignment(stmt);
		if (assignParts) {
			const lhs = convertTypedExpressionToGo(assignParts.lhs);
			const lhsType = resolveExprRawTeluType(assignParts.lhs);
			const rhs = convertTypedExpressionToGo(assignParts.rhs, lhsType);
			emitLine(`${indent()}${lhs} = ${rhs}`);
			return;
		}

		const callMatch = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(stmt);
		if (callMatch) {
			const callee = callMatch[1];
			const meta = procMetaMap.get(callee);
			const calleeParamTypes = subprogramParamTypes.get(callee);
			const args = splitTopLevelArgs(callMatch[2]).map((arg, idx) => {
				if (meta?.pointerParamIndices.has(idx) && !arg.trim().startsWith('&')) {
					return formatAddressableArg(arg);
				}
				const rawParamType = calleeParamTypes?.[idx];
				return convertTypedExpressionToGo(arg, rawParamType);
			});
			emitLine(`${indent()}${sanitizeIdent(callee)}(${args.join(', ')})`);
			return;
		}

		if (procMetaMap.has(stmt)) {
			emitLine(`${indent()}${sanitizeIdent(stmt)}()`);
			return;
		}

		emitLine(`${indent()}// TODO: ${stmt}`);
	};

	const indent = (level = indentLevel): string => '\t'.repeat(Math.max(0, level));

	const emitLine = (text: string, target: 'package' | 'body' = 'body'): void => {
		if (target === 'package') {
			packageDecls.push(text);
		} else {
			bodyLines.push(text);
		}
	};

	for (let i = 0; i < rawLines.length; i++) {
		const original = rawLines[i];
		const rawTrimmed = original.trim();

		if (!rawTrimmed) {
			if (inAlgoritma) {
				emitLine('');
			}
			continue;
		}

		// Multi-line `{ ... }` or `/* ... */` comment continuation
		let lineForCode = original;
		if (inBlockComment) {
			const closeToken = inBlockComment === '{' ? '}' : '*/';
			const closeIdx = original.indexOf(closeToken);
			if (closeIdx === -1) {
				emitLine(`${indent()}// ${rawTrimmed}`);
				continue;
			}
			const beforeClose = original.slice(0, closeIdx).trim();
			if (beforeClose) {
				emitLine(`${indent()}// ${beforeClose}`);
			}
			inBlockComment = null;
			lineForCode = original.slice(closeIdx + closeToken.length);
			if (!lineForCode.trim()) {
				continue;
			}
		}

		const splitResult = splitCodeAndComment(lineForCode);
		let trimmed = splitResult.code;
		let trailingComment = splitResult.trailingComment;
		if (splitResult.opensBlockComment) {
			inBlockComment = splitResult.opensBlockComment;
		}

		// Pure comment line (no code before comment)
		if (!trimmed) {
			if (trailingComment) {
				emitLine(`${indent()}${trailingComment}`);
			}
			continue;
		}

		// Join multi-line `procedure`/`function` header spanning multiple lines
		const joinedHeader = joinMultilineSubprogramHeader(
			rawLines,
			i,
			trimmed,
			trailingComment,
			inBlockComment
		);
		if (joinedHeader) {
			trimmed = joinedHeader.header;
			trailingComment = joinedHeader.trailingComment;
			inBlockComment = joinedHeader.inBlockComment;
			i = joinedHeader.endIdx;
		}

		const bodyStartIdx = bodyLines.length;
		const pkgStartIdx = packageDecls.length;
		const attachTrailingComment = (): void => {
			if (!trailingComment) {
				return;
			}
			if (bodyLines.length > bodyStartIdx) {
				bodyLines[bodyStartIdx] = `${bodyLines[bodyStartIdx]} ${trailingComment}`;
			} else if (packageDecls.length > pkgStartIdx) {
				packageDecls[pkgStartIdx] = `${packageDecls[pkgStartIdx]} ${trailingComment}`;
			}
		};

		// Multi-line struct body: `type Nama < ... >`
		if (inStruct) {
			const appendParsedStructFields = (text: string): void => {
				const parsed = parseStructFields(text);
				if (parsed && parsed.length > 0) {
					for (const field of parsed) {
						recordStructFields(currentStructName, field.names, field.rawType);
						const fieldNames = field.names
							.split(',')
							.map((n) => sanitizeIdent(n.trim()))
							.join(', ');
						currentStructLines.push(
							`\t${fieldNames} ${convertTeluTypeToGo(field.rawType, identRenameMap, scopeConstIntValues)}`
						);
					}
				} else if (text.trim()) {
					currentStructLines.push(`\t// TODO: ${text.trim()}`);
				}
			};

			if (trimmed === '>' || trimmed.endsWith('>')) {
				const beforeClose = trimmed.replace(/>$/, '').trim();
				if (beforeClose) {
					appendParsedStructFields(beforeClose);
				}
				currentStructLines.push('}');
				emitLine(currentStructLines.join('\n'), 'package');
				currentStructLines = [];
				currentStructName = '';
				inStruct = false;
				continue;
			}
			appendParsedStructFields(trimmed);
			continue;
		}

		// Inline or multiline struct: `type Nama < ... >` or `type Nama: < ... >`
		const structStartMatch = /^type\s+([A-Za-z_]\w*)\s*:?\s*<\s*(.*)$/i.exec(trimmed);
		if (structStartMatch) {
			const typeName = structStartMatch[1];
			const safeTypeName = sanitizeIdent(typeName);
			const rest = structStartMatch[2].trim();
			if (rest.includes('>')) {
				const fieldsPart = rest.slice(0, rest.indexOf('>')).trim();
				const linesOut = [`type ${safeTypeName} struct {`];
				const parsed = parseStructFields(fieldsPart);
				if (parsed) {
					for (const field of parsed) {
						recordStructFields(typeName, field.names, field.rawType);
						const fieldNames = field.names
							.split(',')
							.map((n) => sanitizeIdent(n.trim()))
							.join(', ');
						linesOut.push(
							`\t${fieldNames} ${convertTeluTypeToGo(field.rawType, identRenameMap, scopeConstIntValues)}`
						);
					}
				} else if (fieldsPart) {
					linesOut.push(`\t// TODO: ${fieldsPart}`);
				}
				linesOut.push('}');
				emitLine(linesOut.join('\n'), 'package');
			} else {
				inStruct = true;
				currentStructName = typeName;
				currentStructLines = [`type ${safeTypeName} struct {`];
				if (rest) {
					const parsed = parseStructFields(rest);
					if (parsed) {
						for (const field of parsed) {
							recordStructFields(typeName, field.names, field.rawType);
							const fieldNames = field.names
								.split(',')
								.map((n) => sanitizeIdent(n.trim()))
								.join(', ');
							currentStructLines.push(
								`\t${fieldNames} ${convertTeluTypeToGo(field.rawType, identRenameMap, scopeConstIntValues)}`
							);
						}
					}
				}
			}
			continue;
		}

		// Type alias / array type: `type tabInt : array [0..NMAX-1] of integer`
		const typeAliasMatch = /^type\s+([A-Za-z_]\w*)\s*:\s*(.+)$/i.exec(trimmed);
		if (typeAliasMatch) {
			typeAliasRawMap.set(typeAliasMatch[1].toLowerCase(), typeAliasMatch[2].trim());
			const goType = convertTeluTypeToGo(typeAliasMatch[2], identRenameMap, scopeConstIntValues);
			emitLine(`type ${sanitizeIdent(typeAliasMatch[1])} ${goType}`, 'package');
			attachTrailingComment();
			continue;
		}

		// Constant: `constant NMAX : integer = 100`, `const PI : real = 3.14`, or untyped `const PI = 3.14`
		const constMatch = /^(?:constant|const)\s+([A-Za-z_]\w*)(?:\s*:\s*([^=]+))?\s*=\s*(.+)$/i.exec(
			trimmed
		);
		if (constMatch) {
			const constName = constMatch[1];
			const explicitTeluType = constMatch[2]?.trim();
			const rawConstRhs = constMatch[3].trim();
			const target = !inSubprogram ? 'package' : 'body';
			const prefix = target === 'body' ? indent() : '';

			let inferredTeluType = explicitTeluType;
			if (!inferredTeluType) {
				if (charLiteralRegex.test(rawConstRhs)) {
					inferredTeluType = 'char';
				} else if (stringLiteralRegex.test(rawConstRhs)) {
					inferredTeluType = 'string';
				} else if (/^(?:true|false)$/i.test(rawConstRhs)) {
					inferredTeluType = 'boolean';
				} else {
					const resolvedRaw = resolveExprRawTeluType(rawConstRhs);
					if (resolvedRaw) {
						inferredTeluType = resolvedRaw;
					} else {
						const inferConstAddType = (expr: string): 'char' | 'integer' | undefined => {
							const inner = stripOuterParens(expr);
							if (!inner) {
								return undefined;
							}
							if (charLiteralRegex.test(inner)) {
								return 'char';
							}
							const resolvedPrim = normalizePrimitiveTeluType(resolveExprTeluType(inner));
							if (resolvedPrim === 'char') {
								return 'char';
							}
							if (resolvedPrim === 'integer') {
								return 'integer';
							}
							const addSplit = findLastTopLevelBinaryOp(inner, 'add');
							if (addSplit) {
								const leftType = inferConstAddType(inner.slice(0, addSplit.index));
								const rightType = inferConstAddType(inner.slice(addSplit.index + addSplit.len));
								if (addSplit.op === '-') {
									if (leftType === 'char' && rightType === 'char') {
										return 'integer';
									}
									if (leftType === 'char' && rightType === 'integer') {
										return 'char';
									}
									if (leftType === 'integer' && rightType === 'integer') {
										return 'integer';
									}
									return undefined;
								}
								if (
									(leftType === 'char' && rightType === 'integer') ||
									(leftType === 'integer' && rightType === 'char')
								) {
									return 'char';
								}
								if (
									(leftType === 'char' && rightType === 'char') ||
									(leftType === 'integer' && rightType === 'integer')
								) {
									return 'integer';
								}
								return undefined;
							}
							if (
								tryEvalConstantIntExpr(inner, scopeConstIntValues, scopeConstRealValues) !==
								undefined
							) {
								return 'integer';
							}
							return undefined;
						};

						const inferredAdd = inferConstAddType(rawConstRhs);
						if (inferredAdd) {
							inferredTeluType = inferredAdd;
						} else if (
							tryEvalConstantIntExpr(rawConstRhs, scopeConstIntValues, scopeConstRealValues) !==
							undefined
						) {
							inferredTeluType = 'integer';
						} else if (
							tryEvalConstantRealExpr(rawConstRhs, scopeConstIntValues, scopeConstRealValues) !==
							undefined
						) {
							inferredTeluType = 'real';
						}
					}
				}
			}

			const resolvedConstType = inferredTeluType ? resolveTypeAlias(inferredTeluType) : undefined;
			const resolvedLower = normalizePrimitiveTeluType(resolvedConstType);
			if (inferredTeluType) {
				if (!inSubprogram) {
					globalVarTypes.set(constName, inferredTeluType);
				}
				scopeVarTypes.set(constName, inferredTeluType);
			}
			const goType = explicitTeluType
				? convertTeluTypeToGo(explicitTeluType, identRenameMap, scopeConstIntValues)
				: undefined;
			const typeSuffix = goType ? ` ${goType}` : '';

			let foldedExpr: string | undefined;
			if (resolvedLower === 'integer') {
				const evaluatedInt = tryEvalConstantIntExpr(
					rawConstRhs,
					scopeConstIntValues,
					scopeConstRealValues
				);
				scopeConstRealValues.delete(constName);
				if (!inSubprogram) {
					globalConstRealValues.delete(constName);
				}
				if (evaluatedInt !== undefined) {
					scopeConstIntValues.set(constName, evaluatedInt);
					if (!inSubprogram) {
						globalConstIntValues.set(constName, evaluatedInt);
					}
					if (rawConstRhs.includes('^')) {
						foldedExpr = evaluatedInt.toString();
					}
				} else {
					scopeConstIntValues.delete(constName);
					if (!inSubprogram) {
						globalConstIntValues.delete(constName);
					}
				}
			} else if (resolvedLower === 'real') {
				const evaluatedReal = tryEvalConstantRealExpr(
					rawConstRhs,
					scopeConstIntValues,
					scopeConstRealValues
				);
				scopeConstIntValues.delete(constName);
				if (!inSubprogram) {
					globalConstIntValues.delete(constName);
				}
				if (evaluatedReal !== undefined) {
					scopeConstRealValues.set(constName, evaluatedReal);
					if (!inSubprogram) {
						globalConstRealValues.set(constName, evaluatedReal);
					}
					if (rawConstRhs.includes('^')) {
						foldedExpr = String(evaluatedReal);
					}
				} else {
					scopeConstRealValues.delete(constName);
					if (!inSubprogram) {
						globalConstRealValues.delete(constName);
					}
				}
			} else {
				scopeConstIntValues.delete(constName);
				scopeConstRealValues.delete(constName);
				if (!inSubprogram) {
					globalConstIntValues.delete(constName);
					globalConstRealValues.delete(constName);
				}
			}

			if (foldedExpr !== undefined) {
				emitLine(`${prefix}const ${sanitizeIdent(constName)}${typeSuffix} = ${foldedExpr}`, target);
			} else {
				const constExpr = restoreMathPowCalls(
					convertExpressionToGo(
						promoteNumericExpr(rawConstRhs, explicitTeluType ?? inferredTeluType).expr,
						identRenameMap
					)
				);
				const hasRuntimePow = transformOutsideLiterals(constExpr, (span) =>
					span.includes('math.Pow(') ? '__HAS_POW__' : ''
				).includes('__HAS_POW__');
				const declKw = hasRuntimePow ? 'var' : 'const';
				emitLine(
					`${prefix}${declKw} ${sanitizeIdent(constName)}${typeSuffix} = ${constExpr}`,
					target
				);
			}
			attachTrailingComment();
			continue;
		}

		// Forward subprogram declaration inside `kamus` -> skip (Go doesn't need forward decls)
		if (inKamus && /^(procedure|function)\s+[A-Za-z_]\w*/i.test(trimmed)) {
			continue;
		}

		// `program <Nama>`
		const progMatch = /^program\s+([A-Za-z_]\w*)/i.exec(trimmed);
		if (progMatch) {
			inProgram = true;
			inSubprogram = false;
			inKamus = false;
			inAlgoritma = false;
			controlStack = [];
			dependStack = [];
			repeatFlagStack = [];
			activePointerParams = new Set<string>();
			currentFunctionReturnType = undefined;
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			scopeConstIntValues = new Map<string, bigint>(globalConstIntValues);
			scopeConstRealValues = new Map<string, number>(globalConstRealValues);
			emitLine(`// Program ${progMatch[1]}`);
			emitLine(trailingComment ? `func main() { ${trailingComment}` : 'func main() {');
			indentLevel = 1;
			continue;
		}

		// `procedure <Nama>` or `procedure <Nama>(params)`
		const procMatch = /^procedure\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*$/i.exec(trimmed);
		if (procMatch) {
			inSubprogram = true;
			inProgram = false;
			inKamus = false;
			inAlgoritma = false;
			controlStack = [];
			dependStack = [];
			repeatFlagStack = [];
			const params = parseSubprogramParams(procMatch[2] ?? '', true, identRenameMap, globalConstIntValues);
			activePointerParams = new Set<string>();
			currentFunctionReturnType = undefined;
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			scopeConstIntValues = new Map<string, bigint>(globalConstIntValues);
			scopeConstRealValues = new Map<string, number>(globalConstRealValues);
			for (const p of params) {
				for (const name of p.names) {
					if (p.isPointer) {
						activePointerParams.add(sanitizeIdent(name));
					}
					scopeVarTypes.set(name, p.rawType);
					scopeConstIntValues.delete(name);
					scopeConstRealValues.delete(name);
				}
			}
			emitLine('');
			const declLine = `func ${sanitizeIdent(procMatch[1])}(${formatGoParams(params, identRenameMap)}) {`;
			emitLine(trailingComment ? `${declLine} ${trailingComment}` : declLine);
			indentLevel = 1;
			continue;
		}

		// `function <Nama>(params) -> ReturnType` (parentheses optional)
		const funcMatch = /^function\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*(?:->|→)\s*(.+)$/i.exec(
			trimmed
		);
		if (funcMatch) {
			inSubprogram = true;
			inProgram = false;
			inKamus = false;
			inAlgoritma = false;
			controlStack = [];
			dependStack = [];
			repeatFlagStack = [];
			activePointerParams = new Set<string>();
			currentFunctionReturnType = funcMatch[3].trim();
			const params = parseSubprogramParams(funcMatch[2] ?? '', false, identRenameMap, globalConstIntValues);
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			scopeConstIntValues = new Map<string, bigint>(globalConstIntValues);
			scopeConstRealValues = new Map<string, number>(globalConstRealValues);
			for (const p of params) {
				for (const name of p.names) {
					scopeVarTypes.set(name, p.rawType);
					scopeConstIntValues.delete(name);
					scopeConstRealValues.delete(name);
				}
			}
			const retType = convertTeluTypeToGo(funcMatch[3], identRenameMap, globalConstIntValues);
			emitLine('');
			const declLine = `func ${sanitizeIdent(funcMatch[1])}(${formatGoParams(params, identRenameMap)}) ${retType} {`;
			emitLine(trailingComment ? `${declLine} ${trailingComment}` : declLine);
			indentLevel = 1;
			continue;
		}

		// Malformed `function` header missing `-> ReturnType`: still open func block so body doesn't spill to top level
		const incompleteFuncMatch = /^function\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*(?:->|→)?\s*$/i.exec(
			trimmed
		);
		if (incompleteFuncMatch) {
			inSubprogram = true;
			inProgram = false;
			inKamus = false;
			inAlgoritma = false;
			controlStack = [];
			dependStack = [];
			repeatFlagStack = [];
			activePointerParams = new Set<string>();
			currentFunctionReturnType = undefined;
			const params = parseSubprogramParams(
				incompleteFuncMatch[2] ?? '',
				false,
				identRenameMap,
				globalConstIntValues
			);
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			scopeConstIntValues = new Map<string, bigint>(globalConstIntValues);
			scopeConstRealValues = new Map<string, number>(globalConstRealValues);
			for (const p of params) {
				for (const name of p.names) {
					scopeVarTypes.set(name, p.rawType);
					scopeConstIntValues.delete(name);
					scopeConstRealValues.delete(name);
				}
			}
			emitLine('');
			const declLine = `func ${sanitizeIdent(incompleteFuncMatch[1])}(${formatGoParams(params, identRenameMap)}) /* TODO: tambahkan tipe kembalian (-> tipe) */ {`;
			emitLine(trailingComment ? `${declLine} ${trailingComment}` : declLine);
			indentLevel = 1;
			continue;
		}

		// Section markers
		if (/^kamus\b/i.test(trimmed)) {
			inKamus = true;
			inAlgoritma = false;
			if (trailingComment) {
				emitLine(`${indent()}${trailingComment}`);
			}
			continue;
		}
		if (/^algoritma\b/i.test(trimmed)) {
			inKamus = false;
			inAlgoritma = true;
			if (trailingComment) {
				emitLine(`${indent()}${trailingComment}`);
			}
			continue;
		}

		// Unit closers
		if (/^(endprogram|endprocedure|endfunction)\b/i.test(trimmed)) {
			indentLevel = 0;
			emitLine('}');
			attachTrailingComment();
			inProgram = false;
			inSubprogram = false;
			inKamus = false;
			inAlgoritma = false;
			controlStack = [];
			dependStack = [];
			repeatFlagStack = [];
			activePointerParams = new Set<string>();
			currentFunctionReturnType = undefined;
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			scopeConstIntValues = new Map<string, bigint>(globalConstIntValues);
			scopeConstRealValues = new Map<string, number>(globalConstRealValues);
			continue;
		}

		// Variable declarations inside `kamus`
		if (inKamus) {
			const segments = trimmed.split(';').map((s) => s.trim()).filter(Boolean);
			let matchedAny = false;
			for (const seg of segments) {
				const varMatch =
					/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(?!=)([A-Za-z_]\w*(?:\s*\[[^\]]*\]\s*of\s+.+)?)\s*$/i.exec(
						seg
					);
				if (varMatch) {
					const nameList = varMatch[1].split(',').map((n) => n.trim()).filter(Boolean);
					for (const name of nameList) {
						scopeVarTypes.set(name, varMatch[2].trim());
						scopeConstIntValues.delete(name);
						scopeConstRealValues.delete(name);
					}
					const names = nameList.map(sanitizeIdent).join(', ');
					const goType = convertTeluTypeToGo(varMatch[2], identRenameMap, scopeConstIntValues);
					emitLine(`${indent()}var ${names} ${goType}`);
					matchedAny = true;
				}
			}
			if (!matchedAny) {
				emitLine(`${indent()}// TODO: ${trimmed}`);
			}
			attachTrailingComment();
			continue;
		}

		// Statements inside `algoritma`
		if (inAlgoritma) {
			// `depend on <expr>` or `depend on(<expr>)` -> Go `switch <expr> {` (without break/continue)
			const dependMatch = /^depend\s+on(?:\s+|(?=\())(.+)$/i.exec(trimmed);
			if (dependMatch) {
				const rawSwitchExpr = stripOuterParens(dependMatch[1].trim());
				const exprType = resolveExprRawTeluType(rawSwitchExpr);
				const goSwitchExpr = convertTypedExpressionToGo(rawSwitchExpr);
				emitLine(`${indent()}switch ${goSwitchExpr} {`);
				attachTrailingComment();
				dependStack.push({ switchIndent: indentLevel, exprType, inCase: false });
				controlStack.push('depend');
				indentLevel++;
				continue;
			}

			// Closer (`end` / `endcase`) or case branch (`v1, v2 : [stmt]`, `otherwise : [stmt]`, `default : [stmt]`) inside active `depend on`
			if (controlStack[controlStack.length - 1] === 'depend' && dependStack.length > 0) {
				if (/^(?:end|endcase)$/i.test(trimmed)) {
					controlStack.pop();
					const frame = dependStack.pop()!;
					indentLevel = frame.switchIndent;
					emitLine(`${indent()}}`);
					attachTrailingComment();
					continue;
				}

				const isNestedControlHeader =
					/^(?:if|else\s+if|elseif|else|endif|while|endwhile|for|endfor|repeat|until)\b/i.test(
						trimmed
					);
				if (!isNestedControlHeader) {
					const caseParts = splitDependCaseLine(trimmed);
					if (caseParts) {
						const frame = dependStack[dependStack.length - 1];
						frame.inCase = true;
						indentLevel = frame.switchIndent;
						if (/^(?:otherwise|default)$/i.test(caseParts.labelPart)) {
							emitLine(`${indent()}default:`);
						} else {
							const rawVals = splitTopLevelArgs(caseParts.labelPart);
							const goVals = rawVals.map((v) => convertTypedExpressionToGo(v, frame.exprType));
							emitLine(`${indent()}case ${goVals.join(', ')}:`);
						}
						attachTrailingComment();
						indentLevel = frame.switchIndent + 1;
						if (caseParts.inlineStmt) {
							emitSimpleStatement(caseParts.inlineStmt);
						}
						continue;
					}
				}
			}

			// `else if <cond> then` or `elseif <cond> then`
			const elseIfMatch = /^(?:else\s+if|elseif)\s+(.+?)\s+then$/i.exec(trimmed);
			if (elseIfMatch) {
				indentLevel = Math.max(1, indentLevel - 1);
				const cond = convertTypedExpressionToGo(elseIfMatch[1]);
				emitLine(`${indent()}} else if ${cond} {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `else`
			if (/^else$/i.test(trimmed)) {
				indentLevel = Math.max(1, indentLevel - 1);
				emitLine(`${indent()}} else {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `if <cond> then`
			const ifMatch = /^if\s+(.+?)\s+then$/i.exec(trimmed);
			if (ifMatch) {
				const cond = convertTypedExpressionToGo(ifMatch[1]);
				emitLine(`${indent()}if ${cond} {`);
				attachTrailingComment();
				controlStack.push('if');
				indentLevel++;
				continue;
			}

			// `while <cond> do`
			const whileMatch = /^while\s+(.+?)\s+do$/i.exec(trimmed);
			if (whileMatch) {
				const cond = convertTypedExpressionToGo(whileMatch[1]);
				emitLine(`${indent()}for ${cond} {`);
				attachTrailingComment();
				controlStack.push('while');
				indentLevel++;
				continue;
			}

			// `for i <- start to end do` or `for i = start to end do`
			const forMatch = /^for\s+([A-Za-z_]\w*)\s*(?:<-|←|=)\s*(.+?)\s+to\s+(.+?)\s+do$/i.exec(
				trimmed
			);
			if (forMatch) {
				const loopVar = sanitizeIdent(forMatch[1]);
				const loopVarType = resolveExprRawTeluType(forMatch[1]);
				const startExpr = convertTypedExpressionToGo(forMatch[2], loopVarType);
				const endExpr = convertTypedExpressionToGo(forMatch[3], loopVarType);
				if (activePointerParams.has(loopVar)) {
					emitLine(
						`${indent()}for *${loopVar} = ${startExpr}; *${loopVar} <= ${endExpr}; (*${loopVar})++ {`
					);
				} else {
					emitLine(`${indent()}for ${loopVar} = ${startExpr}; ${loopVar} <= ${endExpr}; ${loopVar}++ {`);
				}
				attachTrailingComment();
				controlStack.push('for');
				indentLevel++;
				continue;
			}

			// `repeat`
			if (/^repeat$/i.test(trimmed)) {
				const flagName = allocateRepeatFlag();
				emitLine(`${indent()}for ${flagName} := false; !${flagName}; {`);
				attachTrailingComment();
				controlStack.push('repeat');
				indentLevel++;
				continue;
			}

			// `until <cond>`
			const untilMatch = /^until\s+(.+)$/i.exec(trimmed);
			if (untilMatch) {
				if (controlStack[controlStack.length - 1] === 'repeat') {
					controlStack.pop();
				}
				const flagName = repeatFlagStack.pop();
				if (!flagName) {
					emitLine(`${indent()}// TODO: ${trimmed}`);
					attachTrailingComment();
					continue;
				}
				const cond = convertTypedExpressionToGo(untilMatch[1]);
				emitLine(`${indent()}if ${cond} {`);
				attachTrailingComment();
				emitLine(`${indent(indentLevel + 1)}${flagName} = true`);
				emitLine(`${indent()}}`);
				indentLevel = Math.max(1, indentLevel - 1);
				emitLine(`${indent()}}`);
				continue;
			}

			// `endif` / `endwhile` / `endfor`
			if (/^(endif|endwhile|endfor)$/i.test(trimmed)) {
				const expectedKind =
					trimmed.toLowerCase() === 'endif'
						? 'if'
						: trimmed.toLowerCase() === 'endwhile'
							? 'while'
							: 'for';
				if (controlStack[controlStack.length - 1] === expectedKind) {
					controlStack.pop();
				}
				indentLevel = Math.max(1, indentLevel - 1);
				emitLine(`${indent()}}`);
				attachTrailingComment();
				continue;
			}

			// Simple single-line statements (I/O, return, assignment, call, TODO fallback)
			emitSimpleStatement(trimmed);
			attachTrailingComment();
			continue;
		}

		// Any unrecognized top-level line
		emitLine(`// TODO: ${trimmed}`);
		attachTrailingComment();
	}

	// Close main/subprogram cleanly if user omitted `endprogram` (Relaxed Mode)
	if (inProgram || inSubprogram) {
		emitLine('}');
	}

	if (usesReadChar) {
		bodyLines.push(
			'',
			`func ${readCharFnName}(skipSpace bool) rune {`,
			'\tvar ch rune',
			'\tvar err error',
			'\tfor selesai := false; !selesai; {',
			'\t\tch = 0',
			'\t\t_, err = fmt.Scanf("%c", &ch)',
			"\t\tif err != nil || (ch != '\\r' && ch != '\\n' && (!skipSpace || (ch != ' ' && ch != '\\t'))) {",
			'\t\t\tselesai = true',
			'\t\t}',
			'\t}',
			'\treturn ch',
			'}'
		);
	}

	const header: string[] = ['package main', ''];
	if (usesFmt && usesMath) {
		header.push('import (', '\t"fmt"', '\t"math"', ')', '');
	} else if (usesFmt) {
		header.push('import "fmt"', '');
	} else if (usesMath) {
		header.push('import "math"', '');
	}
	if (packageDecls.length > 0) {
		header.push(...packageDecls, '');
	}

	return [...header, ...bodyLines].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
