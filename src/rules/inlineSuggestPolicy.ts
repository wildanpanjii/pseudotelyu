export type ConfigScope = 'global' | 'workspace' | 'workspaceFolder';

export interface InlineSuggestBackup {
	readonly value: boolean | undefined;
}

export interface InlineSuggestSyncInput {
	readonly mode: 'practice' | 'exam';
	readonly target: ConfigScope;
	/** Value currently written at `target` for `[telu-pseudo].editor.inlineSuggest.enabled` */
	readonly currentAtTarget: boolean | undefined;
	/** Optional non-language `editor.inlineSuggest.enabled` value at `target` */
	readonly scopeNonLangValue?: boolean | undefined;
	/** Previously saved backup for THIS `target` (globalState for 'global', workspaceState for 'workspace'/'workspaceFolder') */
	readonly backup: InlineSuggestBackup | undefined;
	/** Only relevant when `target !== 'global'`: whether parent scope (Workspace or Global) is in 'exam' mode */
	readonly parentIsExam: boolean;
	/** Only relevant when `target !== 'global'`: effective value child would inherit if parent were NOT in 'exam' mode */
	readonly parentNonExamEffective: boolean;
}

export interface InheritedScopeSyncDecision {
	readonly action: 'sync' | 'restore' | 'noop';
	readonly mode?: 'practice' | 'exam';
}

/**
 * Decides how to handle a child scope (Workspace or WorkspaceFolder) during scope sync:
 * - Explicit `teluPseudo.studyMode` at this scope -> always sync with that mode.
 * - Inherited `'exam'` from parent -> if this scope overrides parent Exam with `true`
 *   (via `[telu-pseudo].editor.inlineSuggest.enabled: true` or non-language `editor.inlineSuggest.enabled: true`
 *   while language setting is unset) OR already holds a backup, sync it as `'exam'` so higher-precedence
 *   settings cannot leak `inlineSuggest = true`. Otherwise no-op to avoid touching clean settings.
 * - Inherited `'practice'` -> restore backup if present, otherwise no-op.
 */
export function decideChildScopeAction(params: {
	explicitStudyMode: string | undefined;
	inheritedMode: 'practice' | 'exam';
	langValue: boolean | undefined;
	nonLangValue: boolean | undefined;
	hasBackup: boolean;
}): InheritedScopeSyncDecision {
	if (params.explicitStudyMode !== undefined) {
		return {
			action: 'sync',
			mode: params.explicitStudyMode === 'exam' ? 'exam' : 'practice',
		};
	}

	if (params.inheritedMode === 'exam') {
		const overridesParentExam =
			params.langValue === true ||
			(params.langValue === undefined && params.nonLangValue === true);
		if (overridesParentExam || params.hasBackup) {
			return { action: 'sync', mode: 'exam' };
		}
		return { action: 'noop' };
	}

	return params.hasBackup ? { action: 'restore' } : { action: 'noop' };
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
	const {
		mode,
		target,
		currentAtTarget,
		scopeNonLangValue,
		backup,
		parentIsExam,
		parentNonExamEffective,
	} = input;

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
			scopeOriginal !== undefined
				? scopeOriginal
				: scopeNonLangValue !== undefined
					? scopeNonLangValue
					: parentNonExamEffective;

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
