export type ConfigScope = 'global' | 'workspace' | 'workspaceFolder';

export interface InlineSuggestBackup {
	readonly value: boolean | undefined;
}

export interface InlineSuggestSyncInput {
	readonly mode: 'practice' | 'exam';
	readonly target: ConfigScope;
	/** Value currently written at `target` for `[telu-pseudo].editor.inlineSuggest.enabled` */
	readonly currentAtTarget: boolean | undefined;
	/** Previously saved backup for THIS `target` (globalState for 'global', workspaceState for 'workspace'/'workspaceFolder') */
	readonly backup: InlineSuggestBackup | undefined;
	/** Only relevant when `target === 'workspaceFolder'`: whether parent scope (Workspace or Global) is in 'exam' mode */
	readonly parentIsExam: boolean;
	/** Only relevant when `target === 'workspaceFolder'`: effective value Folder would inherit if parent were NOT in 'exam' mode */
	readonly parentNonExamEffective: boolean;
}

export interface InlineSuggestSyncPlan {
	readonly writeConfig: boolean;
	readonly nextConfigValue?: boolean | undefined;
	readonly writeBackup: boolean;
	readonly nextBackup?: InlineSuggestBackup | undefined;
}

/**
 * Computes the effective `editor.inlineSuggest.enabled` value a WorkspaceFolder would inherit
 * from Workspace / Global / Default if Exam Mode were NOT suppressing the parent scope.
 */
export function resolveParentNonExamEffective(params: {
	wsBackup?: InlineSuggestBackup;
	wsLanguageValue?: boolean;
	wsValue?: boolean;
	globalBackup?: InlineSuggestBackup;
	globalLanguageValue?: boolean;
	globalValue?: boolean;
	defaultValue?: boolean;
}): boolean {
	const wsLangOrig = params.wsBackup !== undefined ? params.wsBackup.value : params.wsLanguageValue;
	const wsOrig = wsLangOrig !== undefined ? wsLangOrig : params.wsValue;
	const globalLangOrig =
		params.globalBackup !== undefined ? params.globalBackup.value : params.globalLanguageValue;
	const globalOrig = globalLangOrig !== undefined ? globalLangOrig : params.globalValue;
	const fallback = params.defaultValue ?? true;

	if (wsOrig !== undefined) {
		return wsOrig;
	}
	if (globalOrig !== undefined) {
		return globalOrig;
	}
	return fallback;
}

/**
 * Pure state-machine planner for syncing `[telu-pseudo].editor.inlineSuggest.enabled`
 * across Global, Workspace, and multi-root WorkspaceFolder scopes.
 */
export function planInlineSuggestSync(input: InlineSuggestSyncInput): InlineSuggestSyncPlan {
	const { mode, target, currentAtTarget, backup, parentIsExam, parentNonExamEffective } = input;

	if (mode === 'exam') {
		const needBackup = backup === undefined;
		const needWrite = currentAtTarget !== false;
		return {
			writeConfig: needWrite,
			nextConfigValue: needWrite ? false : undefined,
			writeBackup: needBackup,
			nextBackup: needBackup ? { value: currentAtTarget } : undefined,
		};
	}

	// mode === 'practice'
	if (target !== 'global' && parentIsExam) {
		const scopeOriginal = backup !== undefined ? backup.value : currentAtTarget;
		const desiredEffective =
			scopeOriginal !== undefined ? scopeOriginal : parentNonExamEffective;

		if (desiredEffective) {
			if (scopeOriginal === true) {
				// User originally set `true` at this scope: restore `true` and clear backup.
				return {
					writeConfig: currentAtTarget !== true,
					nextConfigValue: currentAtTarget !== true ? true : undefined,
					writeBackup: backup !== undefined,
					nextBackup: undefined,
				};
			}
			// User originally had `undefined` at this scope, but parent is Exam (`false`):
			// keep/apply scope-level `true` override and retain backup `{ value: undefined }`
			// until parent leaves Exam Mode.
			const needOverride = currentAtTarget !== true;
			const needBackup = backup === undefined;
			return {
				writeConfig: needOverride,
				nextConfigValue: needOverride ? true : undefined,
				writeBackup: needBackup,
				nextBackup: needBackup ? { value: undefined } : undefined,
			};
		}

		// User manually disabled inlineSuggest (either at this scope or inherited non-exam parent):
		// restore original value if a backup existed and clear backup.
		if (backup !== undefined) {
			return {
				writeConfig: currentAtTarget !== backup.value,
				nextConfigValue: backup.value,
				writeBackup: true,
				nextBackup: undefined,
			};
		}
		return { writeConfig: false, writeBackup: false };
	}

	// Standard Practice restore (global, workspace, or workspaceFolder when parent is NOT in Exam)
	if (backup !== undefined) {
		return {
			writeConfig: currentAtTarget !== backup.value,
			nextConfigValue: backup.value,
			writeBackup: true,
			nextBackup: undefined,
		};
	}

	return { writeConfig: false, writeBackup: false };
}
