import * as vscode from 'vscode';
import { convertPseudocodeToGo } from './converter/goConverter';
import { TeluCompletionProvider } from './providers/completionProvider';
import { getStudyMode, updateDiagnostics } from './providers/diagnosticsProvider';
import { TeluHoverProvider } from './providers/hoverProvider';

export const LANGUAGE_ID = 'telu-pseudo';
const LINT_DEBOUNCE_MS = 350;

export function activate(context: vscode.ExtensionContext): void {
	const selector: vscode.DocumentSelector = { language: LANGUAGE_ID };

	const completionProvider = vscode.languages.registerCompletionItemProvider(
		selector,
		new TeluCompletionProvider(context.extensionPath),
		':',
		' '
	);

	const hoverProvider = vscode.languages.registerHoverProvider(
		selector,
		new TeluHoverProvider()
	);

	const diagnosticCollection = vscode.languages.createDiagnosticCollection(LANGUAGE_ID);
	const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

	const clearTimer = (uri: vscode.Uri): void => {
		const key = uri.toString();
		const existing = debounceTimers.get(key);
		if (existing) {
			clearTimeout(existing);
			debounceTimers.delete(key);
		}
	};

	const refreshAllOpenDocuments = (): void => {
		for (const doc of vscode.workspace.textDocuments) {
			clearTimer(doc.uri);
			updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID, { fromTyping: false });
		}
	};

	// Status Bar: Convert to Go button + Practice/Exam mode toggle
	const convertStatusBar = vscode.window.createStatusBarItem(
		vscode.StatusBarAlignment.Right,
		100
	);
	convertStatusBar.text = '$(arrow-swap) Convert to Go';
	convertStatusBar.tooltip = 'Konversi berkas .alg aktif ke kerangka kode Go';
	convertStatusBar.command = 'teluPseudo.convertToGo';

	const studyModeStatusBar = vscode.window.createStatusBarItem(
		vscode.StatusBarAlignment.Right,
		99
	);
	studyModeStatusBar.command = 'teluPseudo.toggleStudyMode';

	const updateStatusBars = (editor?: vscode.TextEditor): void => {
		const active = editor ?? vscode.window.activeTextEditor;
		const isTeluDoc = active?.document.languageId === LANGUAGE_ID;
		if (!isTeluDoc) {
			convertStatusBar.hide();
			studyModeStatusBar.hide();
			return;
		}

		const studyMode = getStudyMode(active?.document.uri);
		if (studyMode === 'exam') {
			studyModeStatusBar.text = '$(shield) Tel-U: Exam';
			studyModeStatusBar.tooltip =
				'Exam Mode aktif (linter, hover Go, autocomplete, snippet & inline suggest nonaktif; Convert to Go tetap aktif). Klik untuk beralih ke Practice Mode.';
		} else {
			studyModeStatusBar.text = '$(mortar-board) Tel-U: Practice';
			studyModeStatusBar.tooltip =
				'Practice Mode aktif (semua bantuan aktif). Klik untuk beralih ke Exam Mode.';
		}
		convertStatusBar.show();
		studyModeStatusBar.show();
	};

	const resolveStudyModeTarget = (resource?: vscode.Uri): vscode.ConfigurationTarget => {
		const config = vscode.workspace.getConfiguration('teluPseudo', resource);
		const inspected = config.inspect<string>('studyMode');
		const isMultiRoot = Boolean(vscode.workspace.workspaceFile);
		if (isMultiRoot && inspected?.workspaceFolderValue !== undefined) {
			return vscode.ConfigurationTarget.WorkspaceFolder;
		}
		if (
			inspected?.workspaceValue !== undefined ||
			inspected?.workspaceFolderValue !== undefined
		) {
			return vscode.ConfigurationTarget.Workspace;
		}
		return vscode.ConfigurationTarget.Global;
	};

	const getInlineSuggestBackupKey = (
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): string => {
		if (target === vscode.ConfigurationTarget.WorkspaceFolder && resource) {
			const folder = vscode.workspace.getWorkspaceFolder(resource);
			return `inlineSuggestBackup:folder:${folder?.uri.toString() ?? resource.toString()}`;
		}
		if (target === vscode.ConfigurationTarget.Workspace) {
			return 'inlineSuggestBackup:workspace';
		}
		return 'inlineSuggestBackup:global';
	};

	const syncInlineSuggestForStudyMode = async (
		mode: 'practice' | 'exam',
		resource?: vscode.Uri,
		explicitTarget?: vscode.ConfigurationTarget
	): Promise<void> => {
		const target = explicitTarget ?? resolveStudyModeTarget(resource);
		const stateStore =
			target === vscode.ConfigurationTarget.Global
				? context.globalState
				: context.workspaceState;
		const backupKey = getInlineSuggestBackupKey(target, resource);
		const langConfig = vscode.workspace.getConfiguration('editor', {
			uri: resource,
			languageId: LANGUAGE_ID,
		});
		const inspected = langConfig.inspect<boolean>('inlineSuggest.enabled');
		const currentAtTarget =
			target === vscode.ConfigurationTarget.WorkspaceFolder
				? inspected?.workspaceFolderLanguageValue
				: target === vscode.ConfigurationTarget.Workspace
					? inspected?.workspaceLanguageValue
					: inspected?.globalLanguageValue;

		if (mode === 'exam') {
			const existingBackup = stateStore.get<{ value: boolean | undefined }>(backupKey);
			if (!existingBackup) {
				await stateStore.update(backupKey, { value: currentAtTarget });
			}
			if (currentAtTarget !== false) {
				await langConfig.update('inlineSuggest.enabled', false, target, true);
			}
			return;
		}

		const backup = stateStore.get<{ value: boolean | undefined }>(backupKey);
		if (target === vscode.ConfigurationTarget.WorkspaceFolder) {
			const studyInspected = vscode.workspace
				.getConfiguration('teluPseudo', resource)
				.inspect<string>('studyMode');
			const parentMode =
				studyInspected?.workspaceValue !== undefined
					? studyInspected.workspaceValue
					: studyInspected?.globalValue;
			const parentIsExam = parentMode === 'exam';

			if (parentIsExam) {
				if (!backup && currentAtTarget === undefined && langConfig.get<boolean>('inlineSuggest.enabled') === false) {
					await stateStore.update(backupKey, { value: undefined });
					await langConfig.update('inlineSuggest.enabled', true, target, true);
				}
				return;
			}
		}

		if (backup) {
			await langConfig.update('inlineSuggest.enabled', backup.value, target, true);
			await stateStore.update(backupKey, undefined);
		}
	};

	refreshAllOpenDocuments();
	updateStatusBars();
	{
		const activeUri = vscode.window.activeTextEditor?.document.uri;
		void syncInlineSuggestForStudyMode(getStudyMode(activeUri), activeUri);
	}

	const onOpen = vscode.workspace.onDidOpenTextDocument((doc) => {
		updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID, { fromTyping: false });
	});

	const onChange = vscode.workspace.onDidChangeTextDocument((event) => {
		const doc = event.document;
		if (doc.languageId !== LANGUAGE_ID) {
			return;
		}
		clearTimer(doc.uri);
		const timer = setTimeout(() => {
			debounceTimers.delete(doc.uri.toString());
			updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID, { fromTyping: true });
		}, LINT_DEBOUNCE_MS);
		debounceTimers.set(doc.uri.toString(), timer);
	});

	const onSave = vscode.workspace.onDidSaveTextDocument((doc) => {
		clearTimer(doc.uri);
		updateDiagnostics(doc, diagnosticCollection, LANGUAGE_ID, { fromTyping: false });
	});

	const onClose = vscode.workspace.onDidCloseTextDocument((doc) => {
		clearTimer(doc.uri);
		diagnosticCollection.delete(doc.uri);
	});

	const onActiveEditor = vscode.window.onDidChangeActiveTextEditor((editor) => {
		updateStatusBars(editor);
		if (editor?.document.languageId === LANGUAGE_ID) {
			void syncInlineSuggestForStudyMode(
				getStudyMode(editor.document.uri),
				editor.document.uri
			);
		}
	});

	const onConfigChange = vscode.workspace.onDidChangeConfiguration((event) => {
		if (
			event.affectsConfiguration('teluPseudo.mode') ||
			event.affectsConfiguration('teluPseudo.studyMode') ||
			event.affectsConfiguration('teluPseudo.lintOnType')
		) {
			refreshAllOpenDocuments();
			updateStatusBars();
			if (event.affectsConfiguration('teluPseudo.studyMode')) {
				const activeUri = vscode.window.activeTextEditor?.document.uri;
				void syncInlineSuggestForStudyMode(getStudyMode(activeUri), activeUri);
			}
		}
	});

	const toggleStudyModeCommand = vscode.commands.registerCommand(
		'teluPseudo.toggleStudyMode',
		async () => {
			const activeUri = vscode.window.activeTextEditor?.document.uri;
			const nextMode = getStudyMode(activeUri) === 'exam' ? 'practice' : 'exam';
			const config = vscode.workspace.getConfiguration('teluPseudo', activeUri);
			const target = resolveStudyModeTarget(activeUri);
			await config.update('studyMode', nextMode, target);
			await syncInlineSuggestForStudyMode(nextMode, activeUri, target);
			vscode.window.showInformationMessage(
				nextMode === 'exam'
					? 'Tel-U Pseudocode: Exam Mode aktif (bantuan otomatis & inline suggest dinonaktifkan).'
					: 'Tel-U Pseudocode: Practice Mode aktif (semua bantuan aktif).'
			);
		}
	);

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

	const timerCleanup = new vscode.Disposable(() => {
		for (const timer of debounceTimers.values()) {
			clearTimeout(timer);
		}
		debounceTimers.clear();
	});

	context.subscriptions.push(
		completionProvider,
		hoverProvider,
		diagnosticCollection,
		convertStatusBar,
		studyModeStatusBar,
		onOpen,
		onChange,
		onSave,
		onClose,
		onActiveEditor,
		onConfigChange,
		toggleStudyModeCommand,
		convertToGoCommand,
		timerCleanup
	);
}

export function deactivate(): void {
	// Cleanup handled via context.subscriptions
}
