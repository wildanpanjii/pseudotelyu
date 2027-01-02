export interface IndentTextEdit {
	readonly line: number;
	readonly oldIndentLen: number;
	readonly newIndent: string;
}

interface FormatFrame {
	readonly kind: 'if' | 'while' | 'for' | 'repeat' | 'depend';
	readonly baseIndent: string;
	readonly caseLabelIndent?: string;
	readonly caseBodyIndent?: string;
	inCase?: boolean;
	caseMode?: 'none' | 'multiline' | 'inline';
	containedDepend?: boolean;
}

interface ScannerState {
	section: 'top' | 'kamus' | 'algoritma';
	inStruct: boolean;
	stack: FormatFrame[];
	unit?: { closer: string; baseIndent: string; containedDepend: boolean };
}

/**
 * Produces parallel line arrays preserving exact coordinates:
 * - `maskedLines`: comments (`//`, `{...}`, `/*...*\/`) AND string/char literals replaced with spaces.
 * - `commentStrippedLines`: only comments replaced with spaces (string/char literals stay intact so
 *   case labels like `'A' :` and `"nepenthes", "drosera" :` remain recognized as non-empty labels).
 * - `lineEndsInBlockComment`: true when line `i` ends inside an unclosed `{...}` or `/*...*\/` comment
 *   so pressing Enter inside a multiline comment never shifts the comment's alignment (O2-46).
 */
function maskLinesForFormatting(lines: readonly string[]): {
	maskedLines: string[];
	commentStrippedLines: string[];
	lineEndsInBlockComment: boolean[];
} {
	const maskedLines: string[] = [];
	const commentStrippedLines: string[] = [];
	const lineEndsInBlockComment: boolean[] = [];
	let blockComment: '{' | '/*' | null = null;

	for (const line of lines) {
		const masked = line.split('');
		const noComment = line.split('');
		let quote: '"' | "'" | null = null;

		for (let i = 0; i < masked.length; i++) {
			const ch = masked[i];
			const next = masked[i + 1];

			if (blockComment === '{') {
				masked[i] = ' ';
				noComment[i] = ' ';
				if (ch === '}') {
					blockComment = null;
				}
				continue;
			}
			if (blockComment === '/*') {
				masked[i] = ' ';
				noComment[i] = ' ';
				if (ch === '*' && next === '/') {
					masked[i + 1] = ' ';
					noComment[i + 1] = ' ';
					i++;
					blockComment = null;
				}
				continue;
			}
			if (quote) {
				masked[i] = ' ';
				if (ch === '\\' && i + 1 < masked.length) {
					masked[i + 1] = ' ';
					i++;
					continue;
				}
				if (ch === quote) {
					quote = null;
				}
				continue;
			}
			if (ch === '/' && next === '/') {
				for (let j = i; j < masked.length; j++) {
					masked[j] = ' ';
					noComment[j] = ' ';
				}
				break;
			}
			if (ch === '{') {
				masked[i] = ' ';
				noComment[i] = ' ';
				blockComment = '{';
				continue;
			}
			if (ch === '/' && next === '*') {
				masked[i] = ' ';
				masked[i + 1] = ' ';
				noComment[i] = ' ';
				noComment[i + 1] = ' ';
				i++;
				blockComment = '/*';
				continue;
			}
			if (ch === '"' || ch === "'") {
				masked[i] = ' ';
				quote = ch;
				continue;
			}
		}

		maskedLines.push(masked.join(''));
		commentStrippedLines.push(noComment.join(''));
		lineEndsInBlockComment.push(blockComment !== null);
	}

	return { maskedLines, commentStrippedLines, lineEndsInBlockComment };
}

function getLeadingIndent(line: string): string {
	const m = /^([ \t]*)/.exec(line);
	return m ? m[1] : '';
}

/** Finds first top-level `:` (not `:=`) on a masked line (strings/comments already spaces) */
function findTopLevelColon(maskedLine: string): number {
	let parenDepth = 0;
	let bracketDepth = 0;
	for (let i = 0; i < maskedLine.length; i++) {
		const ch = maskedLine[i];
		if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']') {
			bracketDepth = Math.max(0, bracketDepth - 1);
		} else if (parenDepth === 0 && bracketDepth === 0 && ch === ':' && maskedLine[i + 1] !== '=') {
			return i;
		}
	}
	return -1;
}

function hasInlineDependCloseOnHeader(restMasked: string, restLit: string): boolean {
	if (findTopLevelColon(restMasked) !== -1) {
		return true;
	}
	const endMatch = /(?:^|\s)(end|endcase)\s*$/i.exec(restMasked);
	if (!endMatch) {
		return false;
	}
	const before = restLit.slice(0, endMatch.index).trimEnd();
	if (!before) {
		return false;
	}
	if (/[+\-*/%&|^<>=!.,([\s]$/.test(before)) {
		return false;
	}
	if (/\b(?:div|mod|and|or|not)$/i.test(before)) {
		return false;
	}
	return true;
}

function isCaseLabelOnMaskedLine(
	maskedLine: string,
	commentStrippedLine: string
): { colonIdx: number; isInline: boolean } | undefined {
	const trimmed = maskedLine.trim();
	const trimmedWithLit = commentStrippedLine.trim();
	if (!trimmedWithLit) {
		return undefined;
	}
	if (
		/^(?:end$|endcase\b|endprogram\b|endprocedure\b|endfunction\b|endif\b|endwhile\b|endfor\b|until\b|else\s+if\b|elseif\b|else\b|if\b|while\b|for\b|repeat\b|return\b)/i.test(
			trimmed
		) ||
		/^depend\s+on(?:\s+|\(|$)/i.test(trimmedWithLit)
	) {
		return undefined;
	}
	const colonIdx = findTopLevelColon(maskedLine);
	if (colonIdx === -1) {
		return undefined;
	}
	const beforeLit = commentStrippedLine.slice(0, colonIdx).trim();
	if (!beforeLit) {
		return undefined;
	}
	const beforeMasked = maskedLine.slice(0, colonIdx);
	if (/(?:<-|←)/.test(beforeMasked)) {
		return undefined;
	}
	const afterLit = commentStrippedLine.slice(colonIdx + 1).trim();
	return { colonIdx, isInline: afterLit.length > 0 };
}

interface LineStepResult {
	openedKind?: FormatFrame['kind'];
	closedFrame?: FormatFrame;
	unitCloseIndent?: string;
	matchedCase?: { frame: FormatFrame; isInline: boolean };
	matchedElse?: FormatFrame;
}

function stepScannerLine(
	rawLine: string,
	maskedLine: string,
	commentStrippedLine: string,
	indentUnit: string,
	state: ScannerState
): LineStepResult {
	const trimmed = maskedLine.trim();
	const trimmedWithLit = commentStrippedLine.trim();
	if (!trimmedWithLit) {
		return {};
	}
	const lower = trimmed.toLowerCase();
	const baseIndent = getLeadingIndent(rawLine);

	if (state.inStruct) {
		if (trimmed.includes('>')) {
			state.inStruct = false;
		} else if (
			/^(?:program|procedure|function|kamus|algoritma|endprogram|endprocedure|endfunction)\b/i.test(
				trimmed
			)
		) {
			state.inStruct = false;
		} else {
			return {};
		}
	}

	if (/^type\s+[A-Za-z_]\w*\s*:?\s*</i.test(trimmed)) {
		if (!trimmed.includes('>')) {
			state.inStruct = true;
		}
		return {};
	}

	const unitHeader = /^(program|procedure|function)\b/.exec(lower);
	if (unitHeader && state.section !== 'kamus') {
		state.section = 'top';
		state.stack = [];
		state.unit = { closer: `end${unitHeader[1]}`, baseIndent, containedDepend: false };
		return {};
	}
	if (/^kamus\b/.test(lower)) {
		state.section = 'kamus';
		return {};
	}
	if (/^algoritma\b/.test(lower)) {
		state.section = 'algoritma';
		state.stack = [];
		return {};
	}
	if (/^(?:endprogram|endprocedure|endfunction)$/i.test(trimmedWithLit)) {
		const unit = state.unit;
		state.section = 'top';
		state.stack = [];
		state.unit = undefined;
		return unit?.containedDepend && unit.closer === lower ? { unitCloseIndent: unit.baseIndent } : {};
	}

	if (state.section !== 'algoritma') {
		return {};
	}

	const dependMatch = /^(\s*depend\s+on(?:\s+|(?=\()))(.*)$/i.exec(commentStrippedLine);
	if (dependMatch) {
		const restLit = dependMatch[2];
		const restMasked = maskedLine.slice(dependMatch[1].length);
		if (restLit.trim() && !hasInlineDependCloseOnHeader(restMasked, restLit)) {
			if (state.unit) {
				state.unit.containedDepend = true;
			}
			for (const parent of state.stack) {
				parent.containedDepend = true;
			}
			const frame: FormatFrame = {
				kind: 'depend',
				baseIndent,
				caseLabelIndent: baseIndent + indentUnit,
				caseBodyIndent: baseIndent + indentUnit + indentUnit,
				inCase: false,
				caseMode: 'none',
			};
			state.stack.push(frame);
			return { openedKind: 'depend' };
		}
		return {};
	}

	const top = state.stack[state.stack.length - 1];

	// Standalone `end` or `endcase` closing `depend on`
	if (top?.kind === 'depend' && /^(?:end|endcase)$/i.test(trimmed)) {
		const closed = state.stack.pop()!;
		return { closedFrame: closed };
	}

	// Case label inside active `depend on`
	if (top?.kind === 'depend') {
		const caseInfo = isCaseLabelOnMaskedLine(maskedLine, commentStrippedLine);
		if (caseInfo) {
			top.inCase = true;
			top.caseMode = caseInfo.isInline ? 'inline' : 'multiline';
			return { matchedCase: { frame: top, isInline: caseInfo.isInline } };
		}
	}

	// `else if ... then` / `elseif ... then` / `else`
	if (/^(?:else\s+if|elseif|else)\b/i.test(trimmed)) {
		if (top?.kind === 'if') {
			return { matchedElse: top };
		}
		return {};
	}

	// Nested control openers
	if (/^if\b/i.test(trimmed) && !/\bendif\s*$/i.test(trimmed)) {
		state.stack.push({ kind: 'if', baseIndent });
		return { openedKind: 'if' };
	}
	if (/^while\b/i.test(trimmed) && !/\bendwhile\s*$/i.test(trimmed)) {
		state.stack.push({ kind: 'while', baseIndent });
		return { openedKind: 'while' };
	}
	if (/^for\b/i.test(trimmed) && !/\bendfor\s*$/i.test(trimmed)) {
		state.stack.push({ kind: 'for', baseIndent });
		return { openedKind: 'for' };
	}
	if (/^repeat$/i.test(trimmed)) {
		state.stack.push({ kind: 'repeat', baseIndent });
		return { openedKind: 'repeat' };
	}

	// Nested control closers
	if (/^endif$/i.test(trimmed) && top?.kind === 'if') {
		return { closedFrame: state.stack.pop() };
	}
	if (/^endwhile$/i.test(trimmed) && top?.kind === 'while') {
		return { closedFrame: state.stack.pop() };
	}
	if (/^endfor$/i.test(trimmed) && top?.kind === 'for') {
		return { closedFrame: state.stack.pop() };
	}
	if (/^until\b/i.test(trimmed) && top?.kind === 'repeat') {
		return { closedFrame: state.stack.pop() };
	}

	return {};
}

/**
 * Pure context-aware on-type indentation calculator for `depend on` blocks (O1-09).
 * Only emits edits in `depend on` context and at enclosing block closers, preserving VS Code's
 * native indentation everywhere else and keeping `end`/`endValue`, comments, and strings safe.
 */
export function computeOnTypeIndentEdits(
	lines: readonly string[],
	lineIdx: number,
	ch: string,
	indentUnit: string,
	cursorCol?: number
): IndentTextEdit[] {
	if (lineIdx < 0 || lineIdx >= lines.length || (ch !== '\n' && ch !== ':')) {
		return [];
	}

	const { maskedLines, commentStrippedLines, lineEndsInBlockComment } =
		maskLinesForFormatting(lines);
	const state: ScannerState = {
		section: 'top',
		inStruct: false,
		stack: [],
	};

	if (ch === ':') {
		for (let i = 0; i < lineIdx; i++) {
			stepScannerLine(lines[i], maskedLines[i], commentStrippedLines[i], indentUnit, state);
		}
		if (state.section !== 'algoritma' || state.inStruct) {
			return [];
		}
		const top = state.stack[state.stack.length - 1];
		if (!top || top.kind !== 'depend' || !top.caseLabelIndent) {
			return [];
		}
		const caseInfo = isCaseLabelOnMaskedLine(maskedLines[lineIdx], commentStrippedLines[lineIdx]);
		if (!caseInfo) {
			return [];
		}
		if (cursorCol !== undefined && caseInfo.colonIdx !== cursorCol - 1) {
			return [];
		}
		const currentIndent = getLeadingIndent(lines[lineIdx]);
		if (currentIndent === top.caseLabelIndent) {
			return [];
		}
		return [
			{
				line: lineIdx,
				oldIndentLen: currentIndent.length,
				newIndent: top.caseLabelIndent,
			},
		];
	}

	// `ch === '\n'`: user pressed Enter on `prevIdx = lineIdx - 1`, cursor is now on `lineIdx`
	if (lineIdx === 0) {
		return [];
	}
	const prevIdx = lineIdx - 1;
	// Preserve comment alignment when Enter is pressed inside an open `{ ... }` or `/* ... */` block comment (O2-46)
	if (lineEndsInBlockComment[prevIdx]) {
		return [];
	}
	for (let i = 0; i < prevIdx; i++) {
		stepScannerLine(lines[i], maskedLines[i], commentStrippedLines[i], indentUnit, state);
	}

	const hadDependBeforePrev = state.stack.some((f) => f.kind === 'depend' || f.containedDepend);
	const stepRes = stepScannerLine(
		lines[prevIdx],
		maskedLines[prevIdx],
		commentStrippedLines[prevIdx],
		indentUnit,
		state
	);
	const hasDependAfterPrev = state.stack.some((f) => f.kind === 'depend' || f.containedDepend);

	if (!hadDependBeforePrev && !hasDependAfterPrev && stepRes.unitCloseIndent === undefined) {
		return [];
	}

	const edits: IndentTextEdit[] = [];
	const pushIndentEdit = (targetLine: number, desiredIndent: string): void => {
		const curIndent = getLeadingIndent(lines[targetLine]);
		if (curIndent !== desiredIndent) {
			edits.push({
				line: targetLine,
				oldIndentLen: curIndent.length,
				newIndent: desiredIndent,
			});
		}
	};

	if (stepRes.unitCloseIndent !== undefined) {
		pushIndentEdit(prevIdx, stepRes.unitCloseIndent);
		pushIndentEdit(lineIdx, stepRes.unitCloseIndent);
		return edits;
	}

	// 1. Align `prevIdx` itself if it was a closer (`end`/`endcase`/`endif`/`endwhile`/`endfor`/`until`), `else`/`else if`, or case label
	if (stepRes.closedFrame) {
		pushIndentEdit(prevIdx, stepRes.closedFrame.baseIndent);
	} else if (stepRes.matchedCase?.frame.caseLabelIndent) {
		pushIndentEdit(prevIdx, stepRes.matchedCase.frame.caseLabelIndent);
	} else if (stepRes.matchedElse) {
		pushIndentEdit(prevIdx, stepRes.matchedElse.baseIndent);
	}

	// 2. Align newly created `lineIdx`
	const topAfter = state.stack[state.stack.length - 1];
	let expectedCurrIndent: string | undefined;

	if (stepRes.openedKind === 'depend' && topAfter?.caseLabelIndent) {
		expectedCurrIndent = topAfter.caseLabelIndent;
	} else if (stepRes.openedKind && topAfter) {
		expectedCurrIndent = topAfter.baseIndent + indentUnit;
	} else if (stepRes.matchedElse) {
		expectedCurrIndent = stepRes.matchedElse.baseIndent + indentUnit;
	} else if (stepRes.matchedCase) {
		expectedCurrIndent = stepRes.matchedCase.isInline
			? stepRes.matchedCase.frame.caseLabelIndent
			: stepRes.matchedCase.frame.caseBodyIndent;
	} else if (stepRes.closedFrame) {
		if (topAfter?.kind === 'depend') {
			expectedCurrIndent = topAfter.inCase ? topAfter.caseBodyIndent : topAfter.caseLabelIndent;
		} else if (topAfter) {
			expectedCurrIndent = topAfter.baseIndent + indentUnit;
		} else {
			expectedCurrIndent = stepRes.closedFrame.baseIndent;
		}
	} else if (topAfter?.kind === 'depend') {
		if (topAfter.inCase) {
			expectedCurrIndent =
				topAfter.caseMode === 'inline' ? topAfter.caseLabelIndent : topAfter.caseBodyIndent;
		} else {
			expectedCurrIndent = topAfter.caseLabelIndent;
		}
	} else if (topAfter) {
		expectedCurrIndent = topAfter.baseIndent + indentUnit;
	}

	if (expectedCurrIndent !== undefined) {
		pushIndentEdit(lineIdx, expectedCurrIndent);
	}

	return edits;
}
