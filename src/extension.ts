import * as vscode from 'vscode';
import { convertPseudocodeToGo } from './converter/goConverter';
import { TeluCompletionProvider } from './providers/completionProvider';
import { getStudyMode, updateDiagnostics } from './providers/diagnosticsProvider';
import { TeluHoverProvider } from './providers/hoverProvider';
import {
	ConfigScope,
	InlineSuggestBackup,
	planInlineSuggestSync,
	resolveParentNonExamEffective,
} from './rules/inlineSuggestPolicy';

export const LANGUAGE_ID = 'telu-pseudo';
const LINT_DEBOUNCE_MS = 350;

export function activate(context: vscode.ExtensionContext): void {
	const selector: vscode.DocumentSelector = { language: LANGUAGE_ID };

	const completionProvider = vscode.languages.registerCompletionItemProvider(
		selector,
		new TeluCompletionProvider(context.extensionPath),
		':'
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

	const toConfigScope = (target: vscode.ConfigurationTarget): ConfigScope => {
		if (target === vscode.ConfigurationTarget.WorkspaceFolder) {
			return 'workspaceFolder';
		}
		if (target === vscode.ConfigurationTarget.Workspace) {
			return 'workspace';
		}
		return 'global';
	};

	let inlineSuggestSyncChain: Promise<void> = Promise.resolve();
	const enqueueInlineSuggestSync = (fn: () => Promise<void>): Promise<void> => {
		inlineSuggestSyncChain = inlineSuggestSyncChain.then(fn, fn);
		return inlineSuggestSyncChain;
	};

	const syncInlineSuggestForTarget = async (
		mode: 'practice' | 'exam',
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): Promise<void> => {
		const scope = toConfigScope(target);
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
		const backup = stateStore.get<InlineSuggestBackup>(backupKey);

		let parentIsExam = false;
		let parentNonExamEffective = true;
		if (target === vscode.ConfigurationTarget.WorkspaceFolder) {
			const studyInspected = vscode.workspace
				.getConfiguration('teluPseudo', resource)
				.inspect<string>('studyMode');
			const parentMode =
				studyInspected?.workspaceValue !== undefined
					? studyInspected.workspaceValue
					: studyInspected?.globalValue;
			parentIsExam = parentMode === 'exam';
			parentNonExamEffective = resolveParentNonExamEffective({
				wsBackup: context.workspaceState.get<InlineSuggestBackup>(
					getInlineSuggestBackupKey(vscode.ConfigurationTarget.Workspace)
				),
				wsLanguageValue: inspected?.workspaceLanguageValue,
				wsValue: inspected?.workspaceValue,
				globalBackup: context.globalState.get<InlineSuggestBackup>(
					getInlineSuggestBackupKey(vscode.ConfigurationTarget.Global)
				),
				globalLanguageValue: inspected?.globalLanguageValue,
				globalValue: inspected?.globalValue,
				defaultValue: inspected?.defaultLanguageValue ?? inspected?.defaultValue ?? true,
			});
		} else if (target === vscode.ConfigurationTarget.Workspace) {
			const studyInspected = vscode.workspace
				.getConfiguration('teluPseudo', resource)
				.inspect<string>('studyMode');
			parentIsExam = studyInspected?.globalValue === 'exam';
			parentNonExamEffective = resolveParentNonExamEffective({
				globalBackup: context.globalState.get<InlineSuggestBackup>(
					getInlineSuggestBackupKey(vscode.ConfigurationTarget.Global)
				),
				globalLanguageValue: inspected?.globalLanguageValue,
				globalValue: inspected?.globalValue,
				defaultValue: inspected?.defaultLanguageValue ?? inspected?.defaultValue ?? true,
			});
		}

		const plan = planInlineSuggestSync({
			mode,
			target: scope,
			currentAtTarget,
			backup,
			parentIsExam,
			parentNonExamEffective,
		});

		if (plan.writeBackup) {
			await stateStore.update(backupKey, plan.nextBackup);
		}
		if (plan.writeConfig) {
			await langConfig.update('inlineSuggest.enabled', plan.nextConfigValue, target, true);
		}
	};

	const restoreInlineSuggestBackup = async (
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): Promise<void> => {
		const stateStore =
			target === vscode.ConfigurationTarget.Global
				? context.globalState
				: context.workspaceState;
		const backupKey = getInlineSuggestBackupKey(target, resource);
		const backup = stateStore.get<InlineSuggestBackup>(backupKey);
		if (backup === undefined) {
			return;
		}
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
		await stateStore.update(backupKey, undefined);
		if (currentAtTarget !== backup.value) {
			await langConfig.update('inlineSuggest.enabled', backup.value, target, true);
		}
	};

	const syncAllInlineSuggestScopes = (activeUri?: vscode.Uri): Promise<void> =>
		enqueueInlineSuggestSync(async () => {
			const isMultiRoot = Boolean(vscode.workspace.workspaceFile);
			const folders = vscode.workspace.workspaceFolders ?? [];
			const rootStudy = vscode.workspace
				.getConfiguration('teluPseudo')
				.inspect<string>('studyMode');

			// 1. Always sync/restore Global scope first so Global backup is up to date before child scopes read it.
			if (rootStudy?.globalValue === 'exam') {
				await syncInlineSuggestForTarget('exam', vscode.ConfigurationTarget.Global);
			} else {
				await restoreInlineSuggestBackup(vscode.ConfigurationTarget.Global);
			}

			if (isMultiRoot && folders.length > 0) {
				// 2. Sync/restore Workspace scope before WorkspaceFolder overrides.
				if (rootStudy?.workspaceValue !== undefined) {
					const wsMode: 'practice' | 'exam' =
						rootStudy.workspaceValue === 'exam' ? 'exam' : 'practice';
					await syncInlineSuggestForTarget(wsMode, vscode.ConfigurationTarget.Workspace);
				} else {
					await restoreInlineSuggestBackup(vscode.ConfigurationTarget.Workspace);
				}

				// 3. Sync/restore each WorkspaceFolder override.
				for (const folder of folders) {
					const folderStudy = vscode.workspace
						.getConfiguration('teluPseudo', folder.uri)
						.inspect<string>('studyMode');
					if (folderStudy?.workspaceFolderValue !== undefined) {
						const folderMode: 'practice' | 'exam' =
							folderStudy.workspaceFolderValue === 'exam' ? 'exam' : 'practice';
						await syncInlineSuggestForTarget(
							folderMode,
							vscode.ConfigurationTarget.WorkspaceFolder,
							folder.uri
						);
					} else {
						await restoreInlineSuggestBackup(
							vscode.ConfigurationTarget.WorkspaceFolder,
							folder.uri
						);
					}
				}
				return;
			}

			// Single-folder or no-workspace mode
			if (folders.length > 0) {
				const folderStudy = vscode.workspace
					.getConfiguration('teluPseudo', activeUri)
					.inspect<string>('studyMode');
				if (
					folderStudy?.workspaceValue !== undefined ||
					folderStudy?.workspaceFolderValue !== undefined
				) {
					const mode = getStudyMode(activeUri);
					await syncInlineSuggestForTarget(
						mode,
						vscode.ConfigurationTarget.Workspace,
						activeUri
					);
				} else {
					await restoreInlineSuggestBackup(
						vscode.ConfigurationTarget.Workspace,
						activeUri
					);
				}
			}
		});

	refreshAllOpenDocuments();
	updateStatusBars();
	void syncAllInlineSuggestScopes(vscode.window.activeTextEditor?.document.uri);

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
			void syncAllInlineSuggestScopes(editor.document.uri);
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
				void syncAllInlineSuggestScopes(activeUri);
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
			await syncAllInlineSuggestScopes(activeUri);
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
