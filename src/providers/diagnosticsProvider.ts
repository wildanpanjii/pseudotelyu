import * as vscode from 'vscode';
import { analyzeTeluDocument, ValidationMode } from './diagnosticsAnalyzer';

export { AnalyzeOptions, analyzeTeluDocument, LintIssue, ValidationMode } from './diagnosticsAnalyzer';

export type StudyMode = 'practice' | 'exam';
export type LintOnTypeMode = 'smart' | 'onSave' | 'always';

export function getValidationMode(): ValidationMode {
	const config = vscode.workspace.getConfiguration('teluPseudo');
	const mode = config.get<string>('mode', 'strict');
	return mode === 'relaxed' ? 'relaxed' : 'strict';
}

export function getStudyMode(): StudyMode {
	const config = vscode.workspace.getConfiguration('teluPseudo');
	const studyMode = config.get<string>('studyMode', 'practice');
	return studyMode === 'exam' ? 'exam' : 'practice';
}

export function getLintOnTypeMode(): LintOnTypeMode {
	const config = vscode.workspace.getConfiguration('teluPseudo');
	const lintOnType = config.get<string>('lintOnType', 'smart');
	if (lintOnType === 'onSave' || lintOnType === 'always') {
		return lintOnType;
	}
	return 'smart';
}

export function updateDiagnostics(
	document: vscode.TextDocument,
	collection: vscode.DiagnosticCollection,
	languageId: string,
	options: { fromTyping?: boolean } = {}
): void {
	if (document.languageId !== languageId) {
		return;
	}

	if (getStudyMode() === 'exam') {
		collection.delete(document.uri);
		return;
	}

	let isTypingDraft = false;
	if (options.fromTyping) {
		const lintOnType = getLintOnTypeMode();
		if (lintOnType === 'onSave') {
			return;
		}
		isTypingDraft = lintOnType === 'smart';
	}

	const issues = analyzeTeluDocument(document.getText(), getValidationMode(), { isTypingDraft });
	const diagnostics = issues.map((issue) => {
		const range = new vscode.Range(
			issue.line,
			issue.startCol,
			issue.line,
			Math.max(issue.endCol, issue.startCol + 1)
		);
		const severity =
			issue.severity === 'error'
				? vscode.DiagnosticSeverity.Error
				: vscode.DiagnosticSeverity.Warning;
		const diag = new vscode.Diagnostic(range, issue.message, severity);
		diag.source = 'Tel-U Pseudo';
		diag.code = issue.code;
		return diag;
	});

	collection.set(document.uri, diagnostics);
}
