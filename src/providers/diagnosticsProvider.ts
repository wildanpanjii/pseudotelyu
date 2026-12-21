import * as vscode from 'vscode';
import { analyzeTeluDocument, ValidationMode } from './diagnosticsAnalyzer';

export { analyzeTeluDocument, LintIssue, ValidationMode } from './diagnosticsAnalyzer';

export function getValidationMode(): ValidationMode {
	const config = vscode.workspace.getConfiguration('teluPseudo');
	const mode = config.get<string>('mode', 'strict');
	return mode === 'relaxed' ? 'relaxed' : 'strict';
}

export function updateDiagnostics(
	document: vscode.TextDocument,
	collection: vscode.DiagnosticCollection,
	languageId: string
): void {
	if (document.languageId !== languageId) {
		return;
	}

	const issues = analyzeTeluDocument(document.getText(), getValidationMode());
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
