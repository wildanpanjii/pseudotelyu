import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { convertPseudocodeToGo } from './converter/goConverter';
import { TeluCompletionProvider } from './providers/completionProvider';
import { getStudyMode, updateDiagnostics } from './providers/diagnosticsProvider';
import { TeluHoverProvider } from './providers/hoverProvider';
import { TeluOnTypeFormattingProvider } from './providers/onTypeFormattingProvider';
import {
	ConfigScope,
	decideChildScopeAction,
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

	const onTypeFormattingProvider = vscode.languages.registerOnTypeFormattingEditProvider(
		selector,
		new TeluOnTypeFormattingProvider(),
		'\n',
		':'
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

	const normalizeFolderKeyId = (uri: vscode.Uri): string => {
		if (uri.scheme === 'file') {
			let canonical = path.resolve(uri.fsPath);
			try {
				canonical = fs.realpathSync.native(canonical);
			} catch {
				// Keep resolved fsPath if folder no longer exists on disk
			}
			return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
		}
		return uri.toString();
	};

	const resolveBackupStorage = (
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): { store: vscode.Memento; key: string; legacyWorkspaceKey?: string } => {
		const isMultiRoot = Boolean(vscode.workspace.workspaceFile);
		if (target === vscode.ConfigurationTarget.Global) {
			return { store: context.globalState, key: 'inlineSuggestBackup:global' };
		}
		if (target === vscode.ConfigurationTarget.WorkspaceFolder && resource) {
			const folder = vscode.workspace.getWorkspaceFolder(resource);
			const folderUri = folder?.uri ?? resource;
			return {
				store: context.globalState,
				key: `inlineSuggestBackup:folder:${normalizeFolderKeyId(folderUri)}`,
				legacyWorkspaceKey: `inlineSuggestBackup:folder:${folderUri.toString()}`,
			};
		}
		if (target === vscode.ConfigurationTarget.Workspace) {
			if (!isMultiRoot) {
				const folder =
					(resource ? vscode.workspace.getWorkspaceFolder(resource) : undefined) ??
					vscode.workspace.workspaceFolders?.[0];
				if (folder) {
					return {
						store: context.globalState,
						key: `inlineSuggestBackup:folder:${normalizeFolderKeyId(folder.uri)}`,
						legacyWorkspaceKey: 'inlineSuggestBackup:workspace',
					};
				}
			}
			return { store: context.workspaceState, key: 'inlineSuggestBackup:workspace' };
		}
		return { store: context.globalState, key: 'inlineSuggestBackup:global' };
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

	const backupCache = new Map<string, InlineSuggestBackup | undefined>();

	const readBackup = (
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): InlineSuggestBackup | undefined => {
		const { store, key, legacyWorkspaceKey } = resolveBackupStorage(target, resource);
		const cacheKey = `${store === context.globalState ? 'G' : 'W'}:${key}`;
		if (backupCache.has(cacheKey)) {
			return backupCache.get(cacheKey);
		}
		let persisted = store.get<InlineSuggestBackup>(key);
		if (persisted === undefined && legacyWorkspaceKey) {
			persisted = context.workspaceState.get<InlineSuggestBackup>(legacyWorkspaceKey);
		}
		backupCache.set(cacheKey, persisted);
		return persisted;
	};

	const writeBackup = async (
		target: vscode.ConfigurationTarget,
		value: InlineSuggestBackup | undefined,
		resource?: vscode.Uri
	): Promise<void> => {
		const { store, key, legacyWorkspaceKey } = resolveBackupStorage(target, resource);
		const cacheKey = `${store === context.globalState ? 'G' : 'W'}:${key}`;
		backupCache.set(cacheKey, value);
		await store.update(key, value);
		if (value === undefined && legacyWorkspaceKey) {
			if (context.workspaceState.get<InlineSuggestBackup>(legacyWorkspaceKey) !== undefined) {
				await context.workspaceState.update(legacyWorkspaceKey, undefined);
			}
		}
	};

	const syncInlineSuggestForTarget = async (
		mode: 'practice' | 'exam',
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): Promise<void> => {
		const scope = toConfigScope(target);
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
		const scopeNonLangValue =
			target === vscode.ConfigurationTarget.WorkspaceFolder
				? inspected?.workspaceFolderValue
				: target === vscode.ConfigurationTarget.Workspace
					? inspected?.workspaceValue
					: inspected?.globalValue;
		const backup = readBackup(target, resource);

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
				wsBackup: readBackup(vscode.ConfigurationTarget.Workspace),
				wsLanguageValue: inspected?.workspaceLanguageValue,
				wsValue: inspected?.workspaceValue,
				globalBackup: readBackup(vscode.ConfigurationTarget.Global),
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
				globalBackup: readBackup(vscode.ConfigurationTarget.Global),
				globalLanguageValue: inspected?.globalLanguageValue,
				globalValue: inspected?.globalValue,
				defaultValue: inspected?.defaultLanguageValue ?? inspected?.defaultValue ?? true,
			});
		}

		const plan = planInlineSuggestSync({
			mode,
			target: scope,
			currentAtTarget,
			scopeNonLangValue,
			backup,
			parentIsExam,
			parentNonExamEffective,
		});

		if (plan.writeBackup && plan.nextBackup !== undefined) {
			await writeBackup(target, plan.nextBackup, resource);
		}
		if (plan.writeConfig) {
			await langConfig.update('inlineSuggest.enabled', plan.nextConfigValue, target, true);
		}
		if (plan.writeBackup && plan.nextBackup === undefined) {
			await writeBackup(target, undefined, resource);
		}
	};

	const restoreInlineSuggestBackup = async (
		target: vscode.ConfigurationTarget,
		resource?: vscode.Uri
	): Promise<void> => {
		const backup = readBackup(target, resource);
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
		if (currentAtTarget !== backup.value) {
			await langConfig.update('inlineSuggest.enabled', backup.value, target, true);
		}
		await writeBackup(target, undefined, resource);
	};

	const syncAllInlineSuggestScopes = (activeUri?: vscode.Uri): Promise<void> =>
		enqueueInlineSuggestSync(async () => {
			const isMultiRoot = Boolean(vscode.workspace.workspaceFile);
			const folders = vscode.workspace.workspaceFolders ?? [];
			const rootStudy = vscode.workspace
				.getConfiguration('teluPseudo')
				.inspect<string>('studyMode');
			const globalEffective: 'practice' | 'exam' =
				rootStudy?.globalValue === 'exam' ? 'exam' : 'practice';

			// 1. Always sync/restore Global scope first so Global backup is up to date before child scopes read it.
			if (globalEffective === 'exam') {
				await syncInlineSuggestForTarget('exam', vscode.ConfigurationTarget.Global);
			} else {
				await restoreInlineSuggestBackup(vscode.ConfigurationTarget.Global);
			}

			if (isMultiRoot && folders.length > 0) {
				// 2. Sync/restore Workspace scope before WorkspaceFolder scopes.
				const wsLangInspect = vscode.workspace
					.getConfiguration('editor', { languageId: LANGUAGE_ID })
					.inspect<boolean>('inlineSuggest.enabled');
				const wsHasBackup =
					readBackup(vscode.ConfigurationTarget.Workspace) !== undefined;
				const wsDecision = decideChildScopeAction({
					explicitStudyMode: rootStudy?.workspaceValue,
					inheritedMode: globalEffective,
					langValue: wsLangInspect?.workspaceLanguageValue,
					nonLangValue: wsLangInspect?.workspaceValue,
					hasBackup: wsHasBackup,
				});
				if (wsDecision.action === 'sync' && wsDecision.mode) {
					await syncInlineSuggestForTarget(
						wsDecision.mode,
						vscode.ConfigurationTarget.Workspace
					);
				} else if (wsDecision.action === 'restore') {
					await restoreInlineSuggestBackup(vscode.ConfigurationTarget.Workspace);
				}

				const wsEffective: 'practice' | 'exam' =
					rootStudy?.workspaceValue !== undefined
						? rootStudy.workspaceValue === 'exam'
							? 'exam'
							: 'practice'
						: globalEffective;

				// 3. Sync/restore each WorkspaceFolder (including folders inheriting Exam with a manual inlineSuggest=true override).
				for (const folder of folders) {
					const folderStudy = vscode.workspace
						.getConfiguration('teluPseudo', folder.uri)
						.inspect<string>('studyMode');
					const folderLangInspect = vscode.workspace
						.getConfiguration('editor', { uri: folder.uri, languageId: LANGUAGE_ID })
						.inspect<boolean>('inlineSuggest.enabled');
					const folderHasBackup =
						readBackup(vscode.ConfigurationTarget.WorkspaceFolder, folder.uri) !==
						undefined;
					const folderDecision = decideChildScopeAction({
						explicitStudyMode: folderStudy?.workspaceFolderValue,
						inheritedMode: wsEffective,
						langValue: folderLangInspect?.workspaceFolderLanguageValue,
						nonLangValue: folderLangInspect?.workspaceFolderValue,
						hasBackup: folderHasBackup,
					});
					if (folderDecision.action === 'sync' && folderDecision.mode) {
						await syncInlineSuggestForTarget(
							folderDecision.mode,
							vscode.ConfigurationTarget.WorkspaceFolder,
							folder.uri
						);
					} else if (folderDecision.action === 'restore') {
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
				const folderUri = activeUri ?? folders[0].uri;
				const folderStudy = vscode.workspace
					.getConfiguration('teluPseudo', folderUri)
					.inspect<string>('studyMode');
				const wsLangInspect = vscode.workspace
					.getConfiguration('editor', { uri: folderUri, languageId: LANGUAGE_ID })
					.inspect<boolean>('inlineSuggest.enabled');
				const wsHasBackup =
					readBackup(vscode.ConfigurationTarget.Workspace, folderUri) !== undefined;
				const wsExplicitStudyMode =
					folderStudy?.workspaceValue !== undefined
						? folderStudy.workspaceValue
						: folderStudy?.workspaceFolderValue;
				const wsDecision = decideChildScopeAction({
					explicitStudyMode: wsExplicitStudyMode,
					inheritedMode: globalEffective,
					langValue:
						wsLangInspect?.workspaceLanguageValue ??
						wsLangInspect?.workspaceFolderLanguageValue,
					nonLangValue:
						wsLangInspect?.workspaceValue ?? wsLangInspect?.workspaceFolderValue,
					hasBackup: wsHasBackup,
				});
				if (wsDecision.action === 'sync' && wsDecision.mode) {
					await syncInlineSuggestForTarget(
						wsDecision.mode,
						vscode.ConfigurationTarget.Workspace,
						folderUri
					);
				} else if (wsDecision.action === 'restore') {
					await restoreInlineSuggestBackup(
						vscode.ConfigurationTarget.Workspace,
						folderUri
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

	const onWorkspaceFoldersChange = vscode.workspace.onDidChangeWorkspaceFolders(() => {
		void syncAllInlineSuggestScopes(vscode.window.activeTextEditor?.document.uri);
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
		onTypeFormattingProvider,
		diagnosticCollection,
		convertStatusBar,
		studyModeStatusBar,
		onOpen,
		onChange,
		onSave,
		onClose,
		onActiveEditor,
		onWorkspaceFoldersChange,
		onConfigChange,
		toggleStudyModeCommand,
		convertToGoCommand,
		timerCleanup
	);
}

export function deactivate(): void {
	// Cleanup handled via context.subscriptions
}
