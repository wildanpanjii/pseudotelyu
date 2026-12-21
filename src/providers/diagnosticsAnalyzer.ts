import { BLOCK_PAIRS } from '../rules/teluSyntax';

export type ValidationMode = 'strict' | 'relaxed';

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
}

const OPENER_TO_PAIR = new Map(BLOCK_PAIRS.map((p) => [p.open, p]));
const CLOSER_TO_PAIR = new Map(BLOCK_PAIRS.map((p) => [p.close, p]));

/**
 * Replaces comments (`{...}`, `/*...*\/`, `//...`) and string/char literals with spaces
 * while keeping exact line breaks and column offsets intact.
 */
function maskCommentsAndStrings(text: string): string[] {
	const chars = text.split('');
	let i = 0;
	let inCurly = false;
	let inBlock = false;
	let inLine = false;
	let quote: '"' | "'" | null = null;

	while (i < chars.length) {
		const ch = chars[i];
		const next = chars[i + 1];

		if (ch === '\n') {
			inLine = false;
			quote = null;
			i++;
			continue;
		}
		if (ch === '\r') {
			i++;
			continue;
		}

		if (inLine) {
			chars[i] = ' ';
			i++;
			continue;
		}
		if (inCurly) {
			chars[i] = ' ';
			if (ch === '}') {
				inCurly = false;
			}
			i++;
			continue;
		}
		if (inBlock) {
			chars[i] = ' ';
			if (ch === '*' && next === '/') {
				chars[i + 1] = ' ';
				inBlock = false;
				i += 2;
				continue;
			}
			i++;
			continue;
		}
		if (quote) {
			chars[i] = ' ';
			if (ch === '\\' && next && next !== '\n') {
				chars[i + 1] = ' ';
				i += 2;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			i++;
			continue;
		}

		if (ch === '/' && next === '/') {
			inLine = true;
			chars[i] = ' ';
			chars[i + 1] = ' ';
			i += 2;
			continue;
		}
		if (ch === '/' && next === '*') {
			inBlock = true;
			chars[i] = ' ';
			chars[i + 1] = ' ';
			i += 2;
			continue;
		}
		if (ch === '{') {
			inCurly = true;
			chars[i] = ' ';
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			chars[i] = ' ';
			i++;
			continue;
		}

		i++;
	}

	return chars.join('').split(/\r?\n/);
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

/**
 * Pure linter analyzer for Tel-U pseudocode documents (no VS Code host dependency).
 */
export function analyzeTeluDocument(text: string, mode: ValidationMode = 'strict'): LintIssue[] {
	const issues: LintIssue[] = [];
	const maskedLines = maskCommentsAndStrings(text);
	const blockStack: OpenBlock[] = [];

	const globalDeclared = new Set<string>();
	let scopeDeclared = new Set<string>();
	let currentSection: 'top' | 'kamus' | 'algoritma' = 'top';
	let currentUnit: 'none' | 'program' | 'procedure' | 'function' = 'none';
	let sawKamusInProgram = false;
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
		if (/^type\s+[A-Za-z_]\w*/i.test(trimmed)) {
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
			continue;
		}

		if (currentSection === 'kamus' && /^(procedure|function)\s+[A-Za-z_]\w*/i.test(trimmed)) {
			continue;
		}

		const unitMatch = /^(program|procedure|function)\b/i.exec(trimmed);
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
			if (kw === 'program') {
				sawKamusInProgram = false;
			}

			if (kw === 'procedure' || kw === 'function') {
				const parenMatch = /\(([^)]*)\)/.exec(trimmed);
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
			currentSection = 'algoritma';
			continue;
		}

		if (currentSection === 'kamus') {
			const segments = trimmed.split(';');
			for (const seg of segments) {
				const varMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:/.exec(seg.trim());
				if (!varMatch) {
					continue;
				}
				for (const namePart of varMatch[1].split(',')) {
					const id = namePart.trim();
					if (id) {
						scopeDeclared.add(id);
					}
				}
			}
			continue;
		}

		const isElseIf = /^else\s+if\b/i.test(trimmed);
		const controlOpenMatch = !isElseIf ? /^(if|while|for|repeat)\b/i.exec(trimmed) : null;
		if (controlOpenMatch) {
			const kw = controlOpenMatch[1].toLowerCase();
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
			/\b(endif|endwhile|endfor)\s*$/i.exec(trimmed);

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
				currentSection = 'top';
				currentUnit = 'none';
			}
		}

		if (currentSection === 'algoritma') {
			const isConditionHeader = /^(?:if|else\s+if|while|until)\b/i.test(trimmed);
			const isForHeader = /^for\b/i.test(trimmed);

			if (!isConditionHeader && !(isForHeader && mode === 'relaxed')) {
				const assignEqMatch = /(?:^|[^=!<>+\-*/])(=)(?!=)/.exec(rawLine);
				if (assignEqMatch && assignEqMatch.index !== undefined) {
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

			const lhsMatch =
				/^(?:for\s+)?([A-Za-z_]\w*)(?:\[[^\]]*\])?(?:\.[A-Za-z_]\w*)*\s*(?:<-|←)/.exec(
					trimmed
				);
			if (lhsMatch) {
				const varName = lhsMatch[1];
				if (!scopeDeclared.has(varName)) {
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
			}
		}
	}

	for (const unclosed of blockStack) {
		if (unclosed.strictOnly && mode !== 'strict') {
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
