import { mapBasicTypeToGo, mapExpressionOperatorsToGo } from '../rules/teluSyntax';

interface ParsedParam {
	readonly names: string[];
	readonly goType: string;
	readonly isPointer: boolean;
}

interface ProcedureMeta {
	readonly pointerParamIndices: Set<number>;
}

/**
 * Converts a Tel-U type expression (basic type, array, or custom type) to Go syntax.
 * Examples:
 * - `integer` -> `int`
 * - `array [0..NMAX-1] of integer` -> `[NMAX]int`
 * - `array [1..10] of real` -> `[10]float64`
 */
export function convertTeluTypeToGo(rawType: string): string {
	const trimmed = rawType.trim();
	const arrayMatch = /^array\s*\[\s*([^.\]]+)\s*\.\.\s*([^\]]+)\s*\]\s*of\s+(.+)$/i.exec(trimmed);
	if (arrayMatch) {
		const startExpr = arrayMatch[1].trim();
		const endExpr = arrayMatch[2].trim();
		const elemType = convertTeluTypeToGo(arrayMatch[3].trim());

		const startNum = Number(startExpr);
		const endNum = Number(endExpr);
		if (Number.isInteger(startNum) && Number.isInteger(endNum)) {
			const size = endNum - startNum + 1;
			return `[${size}]${elemType}`;
		}

		// Common Alpro 2 pattern: `0..NMAX-1` -> `[NMAX]`
		const zeroBasedMinusOne = /^([A-Za-z_]\w*)\s*-\s*1$/.exec(endExpr);
		if (startExpr === '0' && zeroBasedMinusOne) {
			return `[${zeroBasedMinusOne[1]}]${elemType}`;
		}

		// Common 1-based pattern: `1..N` -> `[N]`
		if (startExpr === '1') {
			return `[${endExpr}]${elemType}`;
		}

		return `[${endExpr}]${elemType}`;
	}

	return mapBasicTypeToGo(trimmed);
}

/** Converts a Tel-U expression (conditions, arithmetic, boolean ops) to Go */
export function convertExpressionToGo(expr: string): string {
	let out = mapExpressionOperatorsToGo(expr.trim());
	// Convert standalone `=` inside condition expressions to `==` (preserve `==`, `!=`, `<=`, `>=`)
	out = out.replace(/(?<![=!<>])=(?!=)/g, '==');
	return out;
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
		const goType = convertTeluTypeToGo(match[3]);
		const isPointer = isProcedure && (activeMode === 'in/out' || activeMode === 'out');

		result.push({ names, goType, isPointer });
	}

	return result;
}

function formatGoParams(params: ParsedParam[]): string {
	return params
		.map((p) => `${p.names.join(', ')} ${p.isPointer ? '*' : ''}${p.goType}`)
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
			if (ch === quote && argString[i - 1] !== '\\') {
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
 * leaving array indexing (`arr[i]`) and struct field access (`rec.field`) intact since Go auto-dereferences those.
 */
function applyPointerDereference(expr: string, pointerParams: ReadonlySet<string>): string {
	if (pointerParams.size === 0) {
		return expr;
	}
	let result = expr;
	for (const param of pointerParams) {
		const re = new RegExp(`(?<!\\.|\\*|&)\\b${param}\\b(?!\\s*[\\[.])`, 'g');
		result = result.replace(re, `*${param}`);
	}
	return result;
}

/** First pass: collect procedure pointer parameter positions so call sites get `&arg` */
function collectProcedureMetadata(lines: string[]): Map<string, ProcedureMeta> {
	const map = new Map<string, ProcedureMeta>();
	for (const line of lines) {
		const match = /^\s*procedure\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i.exec(line);
		if (!match) {
			continue;
		}
		const procName = match[1];
		const params = parseSubprogramParams(match[2], true);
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
		map.set(procName, { pointerParamIndices: pointerIndices });
	}
	return map;
}

/**
 * Converts a Tel-U algorithmic pseudocode document into a Go (`.go`) skeleton.
 * Unrecognized free-text lines are automatically wrapped as `// TODO: ...`.
 */
export function convertPseudocodeToGo(source: string): string {
	const rawLines = source.split(/\r?\n/);
	const procMetaMap = collectProcedureMetadata(rawLines);

	const packageDecls: string[] = [];
	const bodyLines: string[] = [];

	let usesFmt = false;
	let inProgram = false;
	let inSubprogram = false;
	let inKamus = false;
	let inAlgoritma = false;
	let inStruct = false;
	let inBlockComment = false;
	let indentLevel = 0;
	let activePointerParams = new Set<string>();
	let currentStructLines: string[] = [];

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
		const trimmed = original.trim();

		if (!trimmed) {
			if (inAlgoritma) {
				emitLine('');
			}
			continue;
		}

		// Multi-line `{ ... }` or `/* ... */` comment handling
		if (inBlockComment) {
			if (trimmed.includes('}') || trimmed.includes('*/')) {
				inBlockComment = false;
				const cleaned = trimmed.replace(/[}]|\*\//g, '').trim();
				if (cleaned) {
					emitLine(`${indent()}// ${cleaned}`);
				}
			} else {
				emitLine(`${indent()}// ${trimmed}`);
			}
			continue;
		}

		// Single-line or start of `{ ... }` comment
		if (trimmed.startsWith('{')) {
			if (trimmed.endsWith('}')) {
				const inner = trimmed.slice(1, -1).trim();
				emitLine(`${indent()}// ${inner}`);
			} else {
				inBlockComment = true;
				const inner = trimmed.slice(1).trim();
				if (inner) {
					emitLine(`${indent()}// ${inner}`);
				}
			}
			continue;
		}

		if (trimmed.startsWith('//')) {
			emitLine(`${indent()}${trimmed}`);
			continue;
		}

		// Multi-line struct body: `type Nama < ... >`
		if (inStruct) {
			if (trimmed === '>' || trimmed.endsWith('>')) {
				const beforeClose = trimmed.replace(/>$/, '').trim();
				if (beforeClose) {
					const fieldMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(
						beforeClose
					);
					if (fieldMatch) {
						currentStructLines.push(
							`\t${fieldMatch[1].trim()} ${convertTeluTypeToGo(fieldMatch[2])}`
						);
					}
				}
				currentStructLines.push('}');
				emitLine(currentStructLines.join('\n'), 'package');
				currentStructLines = [];
				inStruct = false;
				continue;
			}
			const fieldMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(trimmed);
			if (fieldMatch) {
				currentStructLines.push(
					`\t${fieldMatch[1].trim()} ${convertTeluTypeToGo(fieldMatch[2])}`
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
			const rest = structStartMatch[2].trim();
			if (rest.includes('>')) {
				const fieldsPart = rest.slice(0, rest.indexOf('>')).trim();
				const fields = fieldsPart
					.split(';')
					.map((f) => f.trim())
					.filter(Boolean);
				const linesOut = [`type ${typeName} struct {`];
				for (const f of fields) {
					const fm = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(f);
					if (fm) {
						linesOut.push(`\t${fm[1].trim()} ${convertTeluTypeToGo(fm[2])}`);
					} else {
						linesOut.push(`\t// TODO: ${f}`);
					}
				}
				linesOut.push('}');
				emitLine(linesOut.join('\n'), 'package');
			} else {
				inStruct = true;
				currentStructLines = [`type ${typeName} struct {`];
				if (rest) {
					const fm = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(rest);
					if (fm) {
						currentStructLines.push(`\t${fm[1].trim()} ${convertTeluTypeToGo(fm[2])}`);
					}
				}
			}
			continue;
		}

		// Type alias / array type: `type tabInt : array [0..NMAX-1] of integer`
		const typeAliasMatch = /^type\s+([A-Za-z_]\w*)\s*:\s*(.+)$/i.exec(trimmed);
		if (typeAliasMatch) {
			const goType = convertTeluTypeToGo(typeAliasMatch[2]);
			emitLine(`type ${typeAliasMatch[1]} ${goType}`, 'package');
			continue;
		}

		// Constant: `constant NMAX : integer = 100` or `const PI : real = 3.14`
		const constMatch = /^(?:constant|const)\s+([A-Za-z_]\w*)\s*:\s*([^=]+)=\s*(.+)$/i.exec(
			trimmed
		);
		if (constMatch) {
			const goType = convertTeluTypeToGo(constMatch[2]);
			const target = !inSubprogram ? 'package' : 'body';
			const prefix = target === 'body' ? indent() : '';
			emitLine(`${prefix}const ${constMatch[1]} ${goType} = ${constMatch[3].trim()}`, target);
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
			emitLine(`// Program ${progMatch[1]}`);
			emitLine('func main() {');
			indentLevel = 1;
			continue;
		}

		// `procedure <Nama>(params)`
		const procMatch = /^procedure\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i.exec(trimmed);
		if (procMatch) {
			inSubprogram = true;
			inProgram = false;
			inKamus = false;
			inAlgoritma = false;
			const params = parseSubprogramParams(procMatch[2], true);
			activePointerParams = new Set<string>();
			for (const p of params) {
				if (p.isPointer) {
					for (const name of p.names) {
						activePointerParams.add(name);
					}
				}
			}
			emitLine('');
			emitLine(`func ${procMatch[1]}(${formatGoParams(params)}) {`);
			indentLevel = 1;
			continue;
		}

		// `function <Nama>(params) -> ReturnType`
		const funcMatch = /^function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->|→)\s*(.+)$/i.exec(
			trimmed
		);
		if (funcMatch) {
			inSubprogram = true;
			inProgram = false;
			inKamus = false;
			inAlgoritma = false;
			activePointerParams = new Set<string>();
			const params = parseSubprogramParams(funcMatch[2], false);
			const retType = convertTeluTypeToGo(funcMatch[3]);
			emitLine('');
			emitLine(`func ${funcMatch[1]}(${formatGoParams(params)}) ${retType} {`);
			indentLevel = 1;
			continue;
		}

		// Section markers
		if (/^kamus\b/i.test(trimmed)) {
			inKamus = true;
			inAlgoritma = false;
			continue;
		}
		if (/^algoritma\b/i.test(trimmed)) {
			inKamus = false;
			inAlgoritma = true;
			continue;
		}

		// Unit closers
		if (/^(endprogram|endprocedure|endfunction)\b/i.test(trimmed)) {
			indentLevel = 0;
			emitLine('}');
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
				const varMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(.+)$/.exec(seg);
				if (varMatch) {
					const names = varMatch[1]
						.split(',')
						.map((n) => n.trim())
						.join(', ');
					const goType = convertTeluTypeToGo(varMatch[2]);
					emitLine(`${indent()}var ${names} ${goType}`);
					matchedAny = true;
				}
			}
			if (!matchedAny) {
				emitLine(`${indent()}// TODO: ${trimmed}`);
			}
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
				indentLevel++;
				continue;
			}

			// `else`
			if (/^else$/i.test(trimmed)) {
				indentLevel = Math.max(1, indentLevel - 1);
				emitLine(`${indent()}} else {`);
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
				indentLevel++;
				continue;
			}

			// `for i <- start to end do` or `for i = start to end do`
			const forMatch = /^for\s+([A-Za-z_]\w*)\s*(?:<-|←|=)\s*(.+?)\s+to\s+(.+?)\s+do$/i.exec(
				trimmed
			);
			if (forMatch) {
				const loopVar = forMatch[1];
				const startExpr = convertExpressionToGo(forMatch[2]);
				const endExpr = convertExpressionToGo(forMatch[3]);
				emitLine(`${indent()}for ${loopVar} = ${startExpr}; ${loopVar} <= ${endExpr}; ${loopVar}++ {`);
				indentLevel++;
				continue;
			}

			// `repeat`
			if (/^repeat$/i.test(trimmed)) {
				emitLine(`${indent()}for {`);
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
				continue;
			}

			// `input(...)` / `read(...)` / `scan(...)`
			const inputMatch = /^(?:input|read|scan)\s*\((.*)\)$/i.exec(trimmed);
			if (inputMatch) {
				usesFmt = true;
				const args = splitTopLevelArgs(inputMatch[1]).map((arg) =>
					activePointerParams.has(arg) ? arg : `&${arg}`
				);
				emitLine(`${indent()}fmt.Scan(${args.join(', ')})`);
				continue;
			}

			// `output(...)` / `write(...)` / `print(...)`
			const outputMatch = /^(?:output|write|print)\s*\((.*)\)$/i.exec(trimmed);
			if (outputMatch) {
				usesFmt = true;
				const args = splitTopLevelArgs(outputMatch[1]).map((arg) =>
					applyPointerDereference(convertExpressionToGo(arg), activePointerParams)
				);
				emitLine(`${indent()}fmt.Println(${args.join(', ')})`);
				continue;
			}

			// `return <expr>`
			const returnMatch = /^return(?:\s+(.*))?$/i.exec(trimmed);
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
				continue;
			}

			// Assignment: `lhs <- rhs` (also handles `←` and relaxed `lhs = rhs`)
			const assignMatch =
				/^([A-Za-z_]\w*(?:\[[^\]]*\])*(?:\.[A-Za-z_]\w*(?:\[[^\]]*\])*)*)\s*(?:<-|←|(?<![=!<>])=(?!=))\s*(.+)$/.exec(
					trimmed
				);
			if (assignMatch) {
				const lhs = applyPointerDereference(assignMatch[1].trim(), activePointerParams);
				const rhs = applyPointerDereference(
					convertExpressionToGo(assignMatch[2]),
					activePointerParams
				);
				emitLine(`${indent()}${lhs} = ${rhs}`);
				continue;
			}

			// Procedure / function call statement: `namaProc(arg1, arg2)`
			const callMatch = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(trimmed);
			if (callMatch) {
				const callee = callMatch[1];
				const meta = procMetaMap.get(callee);
				const args = splitTopLevelArgs(callMatch[2]).map((arg, idx) => {
					if (meta?.pointerParamIndices.has(idx) && !arg.startsWith('&')) {
						return activePointerParams.has(arg) ? arg : `&${arg}`;
					}
					return applyPointerDereference(convertExpressionToGo(arg), activePointerParams);
				});
				emitLine(`${indent()}${callee}(${args.join(', ')})`);
				continue;
			}

			// Fallback: unrecognized semi-natural text -> `// TODO: ...`
			emitLine(`${indent()}// TODO: ${trimmed}`);
			continue;
		}

		// Any unrecognized top-level line
		emitLine(`// TODO: ${trimmed}`);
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
