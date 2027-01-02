import * as vscode from 'vscode';
import { computeOnTypeIndentEdits } from '../rules/dependOnFormatter';
import { getStudyMode } from './diagnosticsProvider';

/**
 * Context-aware On-Type Formatting provider for `depend on` blocks (O1-09).
 * - Only runs when VS Code's `editor.formatOnType` is enabled by the user (never mutates user settings).
 * - Disabled completely in Exam Mode so students keep basic indentation without extra formatter assistance.
 */
export class TeluOnTypeFormattingProvider implements vscode.OnTypeFormattingEditProvider {
	public provideOnTypeFormattingEdits(
		document: vscode.TextDocument,
		position: vscode.Position,
		ch: string,
		options: vscode.FormattingOptions
	): vscode.TextEdit[] {
		if (getStudyMode(document.uri) === 'exam') {
			return [];
		}

		const indentUnit = options.insertSpaces ? ' '.repeat(Math.max(1, options.tabSize)) : '\t';
		const lines: string[] = [];
		for (let i = 0; i <= position.line; i++) {
			lines.push(document.lineAt(i).text);
		}

		const rawEdits = computeOnTypeIndentEdits(
			lines,
			position.line,
			ch,
			indentUnit,
			position.character
		);
		return rawEdits.map((e) =>
			vscode.TextEdit.replace(
				new vscode.Range(e.line, 0, e.line, e.oldIndentLen),
				e.newIndent
			)
		);
	}
}
