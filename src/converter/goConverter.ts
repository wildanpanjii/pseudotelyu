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
]);

/** Renames Go reserved keywords / `fmt` (e.g. `range` -> `range_`) so exported Go compiles cleanly */
export function sanitizeGoIdent(name: string): string {
	return GO_RESERVED_IDENTS.has(name) ? `${name}_` : name;
}

/** Sanitizes Go reserved identifiers across a code expression without touching string/char literals */
function sanitizeGoIdentifiersInExpr(expr: string): string {
	return transformOutsideLiterals(expr, (span) =>
		span.replace(/\b([A-Za-z_]\w*)\b/g, (id) => sanitizeGoIdent(id))
	);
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
function convertArrayDimToGo(dim: string): string {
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

	// Common Alpro 2 pattern: `0..NMAX-1` -> `[NMAX]`
	const zeroBasedMinusOne = /^([A-Za-z_]\w*)\s*-\s*1$/.exec(endExpr);
	if (startExpr === '0' && zeroBasedMinusOne) {
		return `[${sanitizeGoIdent(zeroBasedMinusOne[1])}]`;
	}

	// Common 1-based symbolic pattern: `1..N` -> `[N + 1]`
	if (startExpr === '1') {
		return `[${sanitizeGoIdentifiersInExpr(endExpr)} + 1]`;
	}

	return `[${sanitizeGoIdentifiersInExpr(endExpr)}]`;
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
export function convertTeluTypeToGo(rawType: string): string {
	const trimmed = rawType.trim();
	const arrayMatch = /^array\s*\[\s*([^\]]+)\s*\]\s*of\s+(.+)$/i.exec(trimmed);
	if (arrayMatch) {
		const dims = arrayMatch[1]
			.split(',')
			.map((d) => convertArrayDimToGo(d))
			.join('');
		const elemType = convertTeluTypeToGo(arrayMatch[2].trim());
		return `${dims}${elemType}`;
	}

	const mapped = mapBasicTypeToGo(trimmed);
	return mapped === trimmed ? sanitizeGoIdent(mapped) : mapped;
}

/** Converts a Tel-U expression (conditions, arithmetic, boolean ops, 2D indexing) to Go without touching literals */
export function convertExpressionToGo(expr: string): string {
	const indexed = convertMultiDimIndexing(expr.trim());
	return transformOutsideLiterals(indexed, (span) => {
		const opsMapped = mapExpressionOperatorsToGo(span);
		// Convert standalone `=` inside condition expressions to `==` (preserve `==`, `!=`, `<=`, `>=`)
		const eqMapped = opsMapped.replace(/(?<![=!<>])=(?!=)/g, '==');
		return eqMapped.replace(/\b([A-Za-z_]\w*)\b/g, (id) => sanitizeGoIdent(id));
	});
}

/** Parses procedure/function parameter list into typed Go parameter groups */
function parseSubprogramParams(paramText: string, isProcedure: boolean): ParsedParam[] {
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
		const goType = convertTeluTypeToGo(rawType);
		const isPointer = isProcedure && (activeMode === 'in/out' || activeMode === 'out');

		result.push({ names, rawType, goType, isPointer });
	}

	return result;
}

function formatGoParams(params: ParsedParam[]): string {
	return params
		.map((p) => `${p.names.map(sanitizeGoIdent).join(', ')} ${p.isPointer ? '*' : ''}${p.goType}`)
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

/** First pass: collect procedure pointer parameter positions and function return types (ignoring multiline comments) */
function collectSubprogramMetadata(lines: string[]): SubprogramMetadata {
	const procMetaMap = new Map<string, ProcedureMeta>();
	const funcReturnTypes = new Map<string, string>();
	let inBlockComment: BlockCommentKind | null = null;

	for (const line of lines) {
		let activeText = line;
		if (inBlockComment) {
			const closeToken = inBlockComment === '{' ? '}' : '*/';
			const closeIdx = activeText.indexOf(closeToken);
			if (closeIdx === -1) {
				continue;
			}
			inBlockComment = null;
			activeText = activeText.slice(closeIdx + closeToken.length);
		}

		const { code, opensBlockComment } = splitCodeAndComment(activeText);
		if (opensBlockComment) {
			inBlockComment = opensBlockComment;
		}
		if (!code) {
			continue;
		}

		const procMatch = /^procedure\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?/i.exec(code);
		if (procMatch) {
			const procName = procMatch[1];
			const params = parseSubprogramParams(procMatch[2] ?? '', true);
			const pointerIndices = new Set<number>();
			let idx = 0;
			for (const group of params) {
				for (let k = 0; k < group.names.length; k++) {
					if (group.isPointer) {
						pointerIndices.add(idx);
					}
					idx++;
				}
			}
			procMetaMap.set(procName, { pointerParamIndices: pointerIndices });
			continue;
		}
		const funcMatch = /^function\s+([A-Za-z_]\w*)(?:\s*\([^)]*\))?\s*(?:->|→)\s*(.+)$/i.exec(code);
		if (funcMatch) {
			funcReturnTypes.set(funcMatch[1], funcMatch[2].trim());
		}
	}
	return { procMetaMap, funcReturnTypes };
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
 * Converts a Tel-U algorithmic pseudocode document into a Go (`.go`) skeleton.
 * Unrecognized free-text lines are automatically wrapped as `// TODO: ...`.
 */
export function convertPseudocodeToGo(source: string): string {
	const rawLines = source.split(/\r?\n/);
	const { procMetaMap, funcReturnTypes } = collectSubprogramMetadata(rawLines);

	const packageDecls: string[] = [];
	const bodyLines: string[] = [];

	let usesFmt = false;
	let inProgram = false;
	let inSubprogram = false;
	let inKamus = false;
	let inAlgoritma = false;
	let inStruct = false;
	let inBlockComment: BlockCommentKind | null = null;
	let indentLevel = 0;
	let activePointerParams = new Set<string>();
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

	const resolveExprTeluType = (rawExpr: string): string | undefined => {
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
						return resolveTypeAlias(fieldType);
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
							return resolveTypeAlias(arrMatch[2].trim());
						}
						return `array [${dims.slice(consumedDims).join(', ')}] of ${arrMatch[2].trim()}`;
					}
				}
			}
		}

		// Function call: `f()`, `ambilHuruf(x)` (must span the whole expression, not `f() == f()`)
		const calleeName = extractSingleCallName(expr);
		if (calleeName) {
			const retType = funcReturnTypes.get(calleeName);
			return retType ? resolveTypeAlias(retType) : undefined;
		}

		// Simple identifier: `c`
		if (/^[A-Za-z_]\w*$/.test(expr)) {
			const t = scopeVarTypes.get(expr) ?? globalVarTypes.get(expr);
			return t ? resolveTypeAlias(t) : undefined;
		}

		return undefined;
	};

	const formatOutputArg = (arg: string): string => {
		const converted = applyPointerDereference(convertExpressionToGo(arg), activePointerParams);
		const resolvedType = resolveExprTeluType(arg);
		if (resolvedType && resolvedType.toLowerCase() === 'char') {
			return `string(${converted})`;
		}
		return converted;
	};

	/** Converts a single simple statement (assignment, I/O, return, call, or TODO fallback) */
	const emitSimpleStatement = (stmt: string): void => {
		const inputMatch = /^(?:input|read|scan)\s*\((.*)\)$/i.exec(stmt);
		if (inputMatch) {
			usesFmt = true;
			const args = splitTopLevelArgs(inputMatch[1]).map((arg) => {
				const normalized = sanitizeGoIdentifiersInExpr(convertMultiDimIndexing(arg));
				return activePointerParams.has(normalized) ? normalized : `&${normalized}`;
			});
			emitLine(`${indent()}fmt.Scan(${args.join(', ')})`);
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
				const val = applyPointerDereference(
					convertExpressionToGo(returnMatch[1]),
					activePointerParams
				);
				emitLine(`${indent()}return ${val}`);
			} else {
				emitLine(`${indent()}return`);
			}
			return;
		}

		const assignParts = splitValidAssignment(stmt);
		if (assignParts) {
			const lhs = applyPointerDereference(
				sanitizeGoIdentifiersInExpr(convertMultiDimIndexing(assignParts.lhs)),
				activePointerParams
			);
			const rhs = applyPointerDereference(
				convertExpressionToGo(assignParts.rhs),
				activePointerParams
			);
			emitLine(`${indent()}${lhs} = ${rhs}`);
			return;
		}

		const callMatch = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(stmt);
		if (callMatch) {
			const callee = callMatch[1];
			const meta = procMetaMap.get(callee);
			const args = splitTopLevelArgs(callMatch[2]).map((arg, idx) => {
				if (meta?.pointerParamIndices.has(idx) && !arg.startsWith('&')) {
					const normalized = sanitizeGoIdentifiersInExpr(convertMultiDimIndexing(arg));
					return activePointerParams.has(normalized) ? normalized : `&${normalized}`;
				}
				return applyPointerDereference(convertExpressionToGo(arg), activePointerParams);
			});
			emitLine(`${indent()}${sanitizeGoIdent(callee)}(${args.join(', ')})`);
			return;
		}

		if (procMetaMap.has(stmt)) {
			emitLine(`${indent()}${sanitizeGoIdent(stmt)}()`);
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

		const { code: trimmed, trailingComment, opensBlockComment } = splitCodeAndComment(lineForCode);
		if (opensBlockComment) {
			inBlockComment = opensBlockComment;
		}

		// Pure comment line (no code before comment)
		if (!trimmed) {
			if (trailingComment) {
				emitLine(`${indent()}${trailingComment}`);
			}
			continue;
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
			if (trimmed === '>' || trimmed.endsWith('>')) {
				const beforeClose = trimmed.replace(/>$/, '').trim();
				if (beforeClose) {
					const fieldMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(
						beforeClose
					);
					if (fieldMatch) {
						recordStructFields(currentStructName, fieldMatch[1], fieldMatch[2]);
						const fieldNames = fieldMatch[1]
							.split(',')
							.map((n) => sanitizeGoIdent(n.trim()))
							.join(', ');
						currentStructLines.push(
							`\t${fieldNames} ${convertTeluTypeToGo(fieldMatch[2])}`
						);
					}
				}
				currentStructLines.push('}');
				emitLine(currentStructLines.join('\n'), 'package');
				currentStructLines = [];
				currentStructName = '';
				inStruct = false;
				continue;
			}
			const fieldMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(trimmed);
			if (fieldMatch) {
				recordStructFields(currentStructName, fieldMatch[1], fieldMatch[2]);
				const fieldNames = fieldMatch[1]
					.split(',')
					.map((n) => sanitizeGoIdent(n.trim()))
					.join(', ');
				currentStructLines.push(
					`\t${fieldNames} ${convertTeluTypeToGo(fieldMatch[2])}`
				);
			} else {
				currentStructLines.push(`\t// TODO: ${trimmed}`);
			}
			continue;
		}

		// Inline or multiline struct: `type Nama < ... >` or `type Nama: < ... >`
		const structStartMatch = /^type\s+([A-Za-z_]\w*)\s*:?\s*<\s*(.*)$/i.exec(trimmed);
		if (structStartMatch) {
			const typeName = structStartMatch[1];
			const safeTypeName = sanitizeGoIdent(typeName);
			const rest = structStartMatch[2].trim();
			if (rest.includes('>')) {
				const fieldsPart = rest.slice(0, rest.indexOf('>')).trim();
				const fields = fieldsPart
					.split(';')
					.map((f) => f.trim())
					.filter(Boolean);
				const linesOut = [`type ${safeTypeName} struct {`];
				for (const f of fields) {
					const fm = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(f);
					if (fm) {
						recordStructFields(typeName, fm[1], fm[2]);
						const fieldNames = fm[1]
							.split(',')
							.map((n) => sanitizeGoIdent(n.trim()))
							.join(', ');
						linesOut.push(`\t${fieldNames} ${convertTeluTypeToGo(fm[2])}`);
					} else {
						linesOut.push(`\t// TODO: ${f}`);
					}
				}
				linesOut.push('}');
				emitLine(linesOut.join('\n'), 'package');
			} else {
				inStruct = true;
				currentStructName = typeName;
				currentStructLines = [`type ${safeTypeName} struct {`];
				if (rest) {
					const fm = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(rest);
					if (fm) {
						recordStructFields(typeName, fm[1], fm[2]);
						const fieldNames = fm[1]
							.split(',')
							.map((n) => sanitizeGoIdent(n.trim()))
							.join(', ');
						currentStructLines.push(`\t${fieldNames} ${convertTeluTypeToGo(fm[2])}`);
					}
				}
			}
			continue;
		}

		// Type alias / array type: `type tabInt : array [0..NMAX-1] of integer`
		const typeAliasMatch = /^type\s+([A-Za-z_]\w*)\s*:\s*(.+)$/i.exec(trimmed);
		if (typeAliasMatch) {
			typeAliasRawMap.set(typeAliasMatch[1].toLowerCase(), typeAliasMatch[2].trim());
			const goType = convertTeluTypeToGo(typeAliasMatch[2]);
			emitLine(`type ${sanitizeGoIdent(typeAliasMatch[1])} ${goType}`, 'package');
			attachTrailingComment();
			continue;
		}

		// Constant: `constant NMAX : integer = 100` or `const PI : real = 3.14`
		const constMatch = /^(?:constant|const)\s+([A-Za-z_]\w*)\s*:\s*([^=]+)=\s*(.+)$/i.exec(
			trimmed
		);
		if (constMatch) {
			if (!inSubprogram) {
				globalVarTypes.set(constMatch[1], constMatch[2].trim());
			} else {
				scopeVarTypes.set(constMatch[1], constMatch[2].trim());
			}
			const goType = convertTeluTypeToGo(constMatch[2]);
			const target = !inSubprogram ? 'package' : 'body';
			const prefix = target === 'body' ? indent() : '';
			emitLine(
				`${prefix}const ${sanitizeGoIdent(constMatch[1])} ${goType} = ${convertExpressionToGo(constMatch[3])}`,
				target
			);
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
			activePointerParams = new Set<string>();
			scopeVarTypes = new Map<string, string>(globalVarTypes);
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
			const params = parseSubprogramParams(procMatch[2] ?? '', true);
			activePointerParams = new Set<string>();
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			for (const p of params) {
				for (const name of p.names) {
					if (p.isPointer) {
						activePointerParams.add(sanitizeGoIdent(name));
					}
					scopeVarTypes.set(name, p.rawType);
				}
			}
			emitLine('');
			const declLine = `func ${sanitizeGoIdent(procMatch[1])}(${formatGoParams(params)}) {`;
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
			activePointerParams = new Set<string>();
			const params = parseSubprogramParams(funcMatch[2] ?? '', false);
			scopeVarTypes = new Map<string, string>(globalVarTypes);
			for (const p of params) {
				for (const name of p.names) {
					scopeVarTypes.set(name, p.rawType);
				}
			}
			const retType = convertTeluTypeToGo(funcMatch[3]);
			emitLine('');
			const declLine = `func ${sanitizeGoIdent(funcMatch[1])}(${formatGoParams(params)}) ${retType} {`;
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
			activePointerParams = new Set<string>();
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
					}
					const names = nameList.map(sanitizeGoIdent).join(', ');
					const goType = convertTeluTypeToGo(varMatch[2]);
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
			// `else if <cond> then` or `elseif <cond> then`
			const elseIfMatch = /^(?:else\s+if|elseif)\s+(.+?)\s+then$/i.exec(trimmed);
			if (elseIfMatch) {
				indentLevel = Math.max(1, indentLevel - 1);
				const cond = applyPointerDereference(
					convertExpressionToGo(elseIfMatch[1]),
					activePointerParams
				);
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
				const cond = applyPointerDereference(
					convertExpressionToGo(ifMatch[1]),
					activePointerParams
				);
				emitLine(`${indent()}if ${cond} {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `while <cond> do`
			const whileMatch = /^while\s+(.+?)\s+do$/i.exec(trimmed);
			if (whileMatch) {
				const cond = applyPointerDereference(
					convertExpressionToGo(whileMatch[1]),
					activePointerParams
				);
				emitLine(`${indent()}for ${cond} {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `for i <- start to end do` or `for i = start to end do`
			const forMatch = /^for\s+([A-Za-z_]\w*)\s*(?:<-|←|=)\s*(.+?)\s+to\s+(.+?)\s+do$/i.exec(
				trimmed
			);
			if (forMatch) {
				const loopVar = sanitizeGoIdent(forMatch[1]);
				const startExpr = convertExpressionToGo(forMatch[2]);
				const endExpr = convertExpressionToGo(forMatch[3]);
				emitLine(`${indent()}for ${loopVar} = ${startExpr}; ${loopVar} <= ${endExpr}; ${loopVar}++ {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `repeat`
			if (/^repeat$/i.test(trimmed)) {
				emitLine(`${indent()}for {`);
				attachTrailingComment();
				indentLevel++;
				continue;
			}

			// `until <cond>`
			const untilMatch = /^until\s+(.+)$/i.exec(trimmed);
			if (untilMatch) {
				const cond = applyPointerDereference(
					convertExpressionToGo(untilMatch[1]),
					activePointerParams
				);
				emitLine(`${indent()}if ${cond} {`);
				attachTrailingComment();
				emitLine(`${indent(indentLevel + 1)}break`);
				emitLine(`${indent()}}`);
				indentLevel = Math.max(1, indentLevel - 1);
				emitLine(`${indent()}}`);
				continue;
			}

			// `endif` / `endwhile` / `endfor`
			if (/^(endif|endwhile|endfor)$/i.test(trimmed)) {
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

	const header: string[] = ['package main', ''];
	if (usesFmt) {
		header.push('import "fmt"', '');
	}
	if (packageDecls.length > 0) {
		header.push(...packageDecls, '');
	}

	return [...header, ...bodyLines].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
