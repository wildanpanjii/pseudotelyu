import * as vscode from 'vscode';
import { convertPseudocodeToGo } from './converter/goConverter';
import { TeluCompletionProvider } from './providers/completionProvider';
import { updateDiagnostics } from './providers/diagnosticsProvider';
import { TeluHoverProvider } from './providers/hoverProvider';

export const LANGUAGE_ID = 'telu-pseudo';

export function activate(context: vscode.ExtensionContext): void {
	const selector: vscode.DocumentSelector = { language: LANGUAGE_ID };

	const completionProvider = vscode.languages.registerCompletionItemProvider(
		selector,
		new TeluCompletionProvider(),
		':',
		' '
	);

	const hoverProvider = vscode.languages.registerHoverProvider(
		selector,
		new TeluHoverProvider()
	);

	const diagnosticCollection = vscode.languages.createDiagnosticCollection(LANGUAGE_ID);

	const refreshAllOpenDocuments = (): void => {
		for (const doc of vscode.workspace.textDocuments) {
			updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID);
		}
	};

	refreshAllOpenDocuments();

	const onOpen = vscode.workspace.onDidOpenTextDocument((doc) => {
		updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID);
	});

	const onChange = vscode.workspace.onDidChangeTextDocument((event) => {
		updateDiagnostics(event.document, diagnosticCollection, LANGUAGE_ID);
	});

	const onClose = vscode.workspace.onDidCloseTextDocument((doc) => {
		diagnosticCollection.delete(doc.uri);
	});

	const onConfigChange = vscode.workspace.onDidChangeConfiguration((event) => {
		if (event.affectsConfiguration('teluPseudo.mode')) {
			refreshAllOpenDocuments();
		}
	});

	const convertToGoCommand = vscode.commands.registerCommand(
		'teluPseudo.convertToGo',
		async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== LANGUAGE_ID) {
				vscode.window.showWarningMessage(
					'Buka berkas .alg terlebih dahulu untuk menjalankan Convert to Go.'
				);
				return;
			}

			const goCode = convertPseudocodeToGo(editor.document.getText());
			const goDoc = await vscode.workspace.openTextDocument({
				language: 'go',
				content: goCode,
			});
			await vscode.window.showTextDocument(goDoc, vscode.ViewColumn.Beside);
		}
	);

	context.subscriptions.push(
		completionProvider,
		hoverProvider,
		diagnosticCollection,
		onOpen,
		onChange,
		onClose,
		onConfigChange,
		convertToGoCommand
	);
}

export function deactivate(): void {
	// Cleanup resources if needed
}
