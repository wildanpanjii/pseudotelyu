import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { convertPseudocodeToGo, convertTeluTypeToGo } from '../converter/goConverter';
import { analyzeTeluDocument } from '../providers/diagnosticsAnalyzer';
import { computeOnTypeIndentEdits } from '../rules/dependOnFormatter';
import {
	decideChildScopeAction,
	InlineSuggestBackup,
	planInlineSuggestSync,
	resolveParentNonExamEffective,
} from '../rules/inlineSuggestPolicy';
import { loadSnippetDefs } from '../rules/snippetLoader';
import {
	ALL_SYNTAX_ENTRIES,
	extractHoverTokenAtPosition,
	extractHoverTokenFromLine,
	findSyntaxEntry,
	isKeywordManagedBySnippets,
	mapBasicTypeToGo,
	mapExpressionOperatorsToGo,
} from '../rules/teluSyntax';

const HAS_GO = spawnSync('go', ['version'], { encoding: 'utf8' }).status === 0;
let loggedGoSkip = false;

/**
 * Compiles generated Go source with `go build` (when Go is available on PATH)
 * and optionally executes the binary to verify exact stdout.
 */
function verifyGoProgram(
	label: string,
	goCode: string,
	expectedStdout?: string,
	stdinInput?: string
): void {
	if (!HAS_GO) {
		if (!loggedGoSkip) {
			console.log('SKIP: go tidak ditemukan di PATH — melewati verifikasi go build');
			loggedGoSkip = true;
		}
		return;
	}
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telu-pseudo-go-'));
	try {
		const goFile = path.join(tmpDir, 'main.go');
		const binFile = path.join(tmpDir, process.platform === 'win32' ? 'app.exe' : 'app');
		fs.writeFileSync(goFile, goCode, 'utf8');

		const build = spawnSync('go', ['build', '-o', binFile, 'main.go'], {
			cwd: tmpDir,
			env: { ...process.env, GO111MODULE: 'off' },
			encoding: 'utf8',
		});
		assert.equal(
			build.status,
			0,
			`[${label}] go build failed:\n${build.stderr}\n--- Go source ---\n${goCode}`
		);

		if (expectedStdout !== undefined) {
			const run = spawnSync(binFile, [], {
				cwd: tmpDir,
				input: stdinInput,
				encoding: 'utf8',
			});
			assert.equal(run.status, 0, `[${label}] binary exited with ${run.status}: ${run.stderr}`);
			const actual = run.stdout.replace(/\r\n/g, '\n').trimEnd();
			assert.equal(actual, expectedStdout, `[${label}] unexpected stdout`);
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

function runTest(name: string, fn: () => void): void {
	try {
		fn();
		console.log(`PASS: ${name}`);
	} catch (err) {
		console.error(`FAIL: ${name}`);
		throw err;
	}
}

const examplesDir = path.resolve(__dirname, '..', '..', 'examples');

runTest('teluSyntax: lookup & mappings', () => {
	assert.equal(mapBasicTypeToGo('integer'), 'int');
	assert.equal(mapBasicTypeToGo('real'), 'float64');
	assert.equal(mapBasicTypeToGo('boolean'), 'bool');
	assert.equal(findSyntaxEntry('in/out')?.goEquivalent, '<param> *<tipe> (pointer)');
	assert.equal(findSyntaxEntry('write')?.keyword, 'output');
	assert.equal(mapExpressionOperatorsToGo('a div b + c mod 2 and not ok'), 'a / b + c % 2 && !ok');
});

runTest('diagnostics: all 3 example .alg files pass with 0 issues in strict mode', () => {
	const files = [
		'01_konversi_suhu.alg',
		'02_percabangan_perulangan.alg',
		'03_subprogram_struct_array.alg',
	];
	for (const file of files) {
		const content = fs.readFileSync(path.join(examplesDir, file), 'utf8');
		const issues = analyzeTeluDocument(content, 'strict');
		assert.equal(
			issues.length,
			0,
			`Expected 0 issues in ${file}, got: ${JSON.stringify(issues)}`
		);
	}
});

runTest('diagnostics: detects unclosed if, wrong = assignment, undeclared var, missing kamus', () => {
	const broken = [
		'program Uji',
		'algoritma',
		'    x = 10',
		'    if x > 5 then',
		'        y <- 20',
		'endprogram',
	].join('\n');

	const issues = analyzeTeluDocument(broken, 'strict');
	const codes = new Set(issues.map((i) => i.code));
	assert.ok(codes.has('missing-kamus'), 'should flag missing kamus');
	assert.ok(!codes.has('assignment-operator'), '= assignment is valid in strict mode too');
	assert.ok(codes.has('undeclared-variable'), 'should flag undeclared variable y');
	assert.ok(codes.has('unclosed-block'), 'should flag unclosed if block');
});

runTest('diagnostics: relaxed mode allows missing endprogram', () => {
	const relaxedCode = [
		'program Ringkas',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- 1',
	].join('\n');

	assert.equal(analyzeTeluDocument(relaxedCode, 'strict').length, 1);
	assert.equal(analyzeTeluDocument(relaxedCode, 'relaxed').length, 0);
});

runTest('converter: array & basic types', () => {
	assert.equal(convertTeluTypeToGo('array [0..NMAX-1] of integer'), '[NMAX]int');
	assert.equal(convertTeluTypeToGo('array [1..10] of real'), '[11]float64');
	assert.equal(convertTeluTypeToGo('array [1..N] of integer'), '[N + 1]int');
	assert.equal(convertTeluTypeToGo('array [0..6] of string'), '[7]string');
});

runTest('converter QA fixes: string literals, 1-based array, trailing comments, procedure without ()', () => {
	const src = [
		'procedure Cetak',
		'algoritma',
		'    output("Budi and Ani = teman, 7 mod 2")',
		'endprocedure',
		'',
		'program UjiQA',
		'kamus',
		'    T : array [1..10] of integer',
		'    x : integer {nilai awal}',
		'algoritma',
		'    x <- 1 {nilai awal}',
		'    T[10] <- 1',
		'    if x > 0 then // cek',
		'        Cetak',
		'        output(T[10])',
		'    endif',
		'endprogram',
	].join('\n');

	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('func Cetak() {'), 'procedure without () should become func Cetak() {');
	assert.ok(
		go.includes('fmt.Println("Budi and Ani = teman, 7 mod 2")'),
		'string literal contents must remain untouched'
	);
	assert.ok(go.includes('var T [11]int'), '1-based array [1..10] should allocate 11 slots');
	assert.ok(go.includes('var x int // nilai awal'), 'trailing comment in kamus should convert');
	assert.ok(go.includes('x = 1 // nilai awal'), 'trailing {comment} on assignment should convert');
	assert.ok(go.includes('if x > 0 { // cek'), 'trailing // comment on if should convert');
	assert.ok(go.includes('\t\tCetak()'), 'call to zero-arg procedure without () should become Cetak()');
	verifyGoProgram('QA round 1', go, 'Budi and Ani = teman, 7 mod 2\n1');
});

runTest('diagnostics QA fixes: missing then, do, unexpected else, and missing algoritma', () => {
	const missingKeywords = [
		'program Uji',
		'kamus',
		'    x : integer',
		'algoritma',
		'    if x > 0',
		'        x <- 1',
		'    endif',
		'    while x > 0',
		'        x <- x - 1',
		'    endwhile',
		'    else',
		'endprogram',
	].join('\n');

	const kwIssues = analyzeTeluDocument(missingKeywords, 'strict');
	const kwCodes = kwIssues.map((i) => i.code);
	assert.ok(kwCodes.includes('missing-then'), 'should flag if without then');
	assert.ok(kwCodes.includes('missing-do'), 'should flag while without do');
	assert.ok(kwCodes.includes('unexpected-else'), 'should flag else without active if');

	const missingAlgoWithInstr = [
		'program TanpaAlgo',
		'kamus',
		'    x : integer',
		'    x <- 1',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		const issues = analyzeTeluDocument(missingAlgoWithInstr, mode);
		const codes = issues.map((i) => i.code);
		assert.ok(codes.includes('missing-algoritma'), `${mode}: should flag missing algoritma`);
		assert.ok(
			!codes.includes('unclosed-block'),
			`${mode}: should NOT falsely flag unclosed program when endprogram exists`
		);
	}

	const missingAlgoEmpty = ['program Kosong', 'kamus', '    x : integer', 'endprogram'].join('\n');
	assert.ok(
		analyzeTeluDocument(missingAlgoEmpty, 'strict').some((i) => i.code === 'missing-algoritma'),
		'should flag missing algoritma even before empty endprogram'
	);
});

runTest('diagnostics QA round 2: typo in kamus (missing : and =), unclosed comment, inline blocks', () => {
	const typoMissingColon = [
		'program UjiKamus',
		'kamus',
		'    x integer',
		'    y : integer',
		'algoritma',
		'    y <- 1',
		'endprogram',
	].join('\n');

	for (const sample of [
		typoMissingColon,
		typoMissingColon.replace('x integer', 'x = integer'),
	]) {
		const kamusIssues = analyzeTeluDocument(sample, 'strict');
		const kamusCodes = kamusIssues.map((i) => i.code);
		assert.ok(kamusCodes.includes('invalid-declaration'), 'should flag invalid declaration in kamus');
		assert.ok(!kamusCodes.includes('missing-algoritma'), 'must NOT falsely flag missing-algoritma');
		assert.ok(!kamusCodes.includes('undeclared-variable'), 'y must remain recognized as declared');
	}

	const unclosedComment = [
		'program Komentar',
		'kamus',
		'    { komentar lupa ditutup',
		'    x : integer',
		'algoritma',
		'    x <- 1',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		const issues = analyzeTeluDocument(unclosedComment, mode);
		assert.ok(
			issues.some((i) => i.code === 'unclosed-comment'),
			`${mode}: should flag unclosed '{' comment`
		);
	}

	const inlineBlocks = [
		'program InlineBlocks',
		'kamus',
		'    x, i : integer',
		'algoritma',
		'    x <- 1',
		'    if x > 0 then output("ya else tidak") endif',
		'    if x == 1 then output("1") else if x == 2 then output("2") else output("3") endif',
		'    while x > 0 do x <- x - 1 endwhile',
		'    for i <- 1 to 3 do output(i) endfor',
		'    repeat x <- x + 1 until x > 3',
		'endprogram',
	].join('\n');

	const inlineIssues = analyzeTeluDocument(inlineBlocks, 'strict');
	const inlineErrors = inlineIssues.filter((i) => i.code === 'inline-block');
	assert.equal(inlineErrors.length, 5, `expected 5 inline-block errors, got ${inlineErrors.length}`);
	assert.ok(
		!inlineIssues.some((i) => i.code === 'unclosed-block'),
		'inline blocks with matching closers must NOT cascade into unclosed-block errors'
	);
});

runTest('converter QA round 2: char output wraps var, array elem, struct field, and func call', () => {
	const src = [
		'type Mhs <',
		'    nilai : char',
		'    nim : integer',
		'>',
		'type tabChar : array [1..5] of char',
		'',
		'function f() -> char',
		'algoritma',
		"    return 'A'",
		'endfunction',
		'',
		'program UjiChar',
		'kamus',
		'    c : char',
		'    T : tabChar',
		'    m : Mhs',
		'algoritma',
		"    c <- '='",
		"    T[1] <- 'A'",
		"    m.nilai <- 'A'",
		'    m.nim <- 10',
		'    output(c, T[1], m.nilai, f(), m.nim)',
		'endprogram',
	].join('\n');

	const go = convertPseudocodeToGo(src);
	assert.ok(
		go.includes('fmt.Println(string(c), string(T[1]), string(m.nilai), string(f()), m.nim)'),
		`expected char args wrapped with string(), got:\n${go}`
	);
	verifyGoProgram('char exprs', go, '= A A A 10');
});

runTest('converter QA round 2b: f()==f() bool not wrapped, multiline comment ignored, parens in char literals', () => {
	const eqAndParens = [
		'function f() -> char',
		'algoritma',
		"    return 'A'",
		'endfunction',
		'',
		'program UjiRegresi',
		'kamus',
		'algoritma',
		'    output(f() == f())',
		"    output(')', (')'), ('A'))",
		'endprogram',
	].join('\n');

	const go1 = convertPseudocodeToGo(eqAndParens);
	assert.ok(
		go1.includes('fmt.Println(f() == f())'),
		`f() == f() must NOT be wrapped with string(), got:\n${go1}`
	);
	assert.ok(
		go1.includes("fmt.Println(string(')'), string((')')), string(('A')))"),
		`char literals inside parens must all wrap with string(), got:\n${go1}`
	);
	verifyGoProgram('f()==f() and parens', go1, 'true\n) ) A');

	const commentedFuncCurly = [
		'function f() -> integer',
		'algoritma',
		'    return 65',
		'endfunction',
		'{ contoh dokumentasi:',
		'function f() -> char',
		'}',
		'program UjiKomentar',
		'kamus',
		'algoritma',
		'    output(f())',
		'endprogram',
	].join('\n');

	const commentedFuncSlash = commentedFuncCurly
		.replace('{ contoh dokumentasi:', '/* contoh dokumentasi:')
		.replace('}', '*/');

	for (const [label, src] of [
		['commented curly', commentedFuncCurly],
		['commented slash', commentedFuncSlash],
	] as const) {
		const go = convertPseudocodeToGo(src);
		assert.ok(
			go.includes('fmt.Println(f())') && !go.includes('string(f())'),
			`multiline comment must NOT override function return type, got:\n${go}`
		);
		verifyGoProgram(label, go, '65');
	}
});

runTest('converter QA round 2c: pointer multiply/div without spaces, backslash & emoji char literals', () => {
	const pointerSrc = [
		'procedure gandakan(in/out x : integer)',
		'algoritma',
		'    if 2*x > 4 then',
		'        x <- 2*x',
		'    endif',
		'endprocedure',
		'',
		'procedure bagiSepuluh(in/out x : integer)',
		'algoritma',
		'    x <- 12/x',
		'endprocedure',
		'',
		'program UjiPointerDanChar',
		'kamus',
		'    v : integer',
		'algoritma',
		'    v <- 3',
		'    gandakan(v)',
		'    output(v)',
		'    bagiSepuluh(v)',
		'    output(v)',
		"    output('\\\\', 'A')",
		"    output('😀')",
		'endprogram',
	].join('\n');

	const go = convertPseudocodeToGo(pointerSrc);
	assert.ok(go.includes('if 2*(*x) > 4 {'), `2*x in condition must deref safely, got:\n${go}`);
	assert.ok(go.includes('*x = 2*(*x)'), `2*x in assignment must deref safely, got:\n${go}`);
	assert.ok(go.includes('*x = 12/(*x)'), `12/x must not form /* comment, got:\n${go}`);
	assert.ok(
		go.includes("fmt.Println(string('\\\\'), string('A'))"),
		`escaped backslash char literal must split cleanly, got:\n${go}`
	);
	assert.ok(go.includes("fmt.Println(string('😀'))"), `emoji char literal must wrap with string(), got:\n${go}`);
	verifyGoProgram('pointer & slash/emoji char', go, '6\n2\n\\ A\n😀');
});

runTest('diagnostics QA round 2c: := typo, empty type msg, empty elseif/if cond, elseif after else', () => {
	const mixedTypo = [
		'program MixedTypo',
		'kamus',
		'    x := integer; y : integer',
		'algoritma',
		'    y <- 1',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		const issues = analyzeTeluDocument(mixedTypo, mode);
		assert.ok(
			issues.some((i) => i.code === 'invalid-declaration' && i.message.includes(':=')),
			`${mode}: x := integer must be flagged as invalid-declaration`
		);
		assert.ok(
			!issues.some((i) => i.code === 'undeclared-variable'),
			`${mode}: y on same line must still be declared`
		);
	}

	const emptyType = [
		'program EmptyType',
		'kamus',
		'    x : ; y : integer',
		'algoritma',
		'    y <- 1',
		'endprogram',
	].join('\n');

	const emptyIssues = analyzeTeluDocument(emptyType, 'strict');
	const emptyDiag = emptyIssues.find((i) => i.code === 'invalid-declaration');
	assert.ok(emptyDiag, 'x : must be flagged as invalid-declaration');
	assert.ok(
		emptyDiag.message.toLowerCase().includes('tipe') && !emptyDiag.message.includes('kurang tanda'),
		`empty type message should mention missing type, got: ${emptyDiag.message}`
	);

	const elseifEmpty = [
		'program ElseIfEmpty',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- 1',
		'    if x > 0 then',
		'        output(x)',
		'    elseif then',
		'        output(0)',
		'    endif',
		'endprogram',
	].join('\n');

	assert.ok(
		analyzeTeluDocument(elseifEmpty, 'strict').some((i) => i.code === 'missing-condition'),
		'elseif then without condition must be flagged as missing-condition'
	);

	const afterElse = [
		'program AfterElse',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- -1',
		'    if x > 0 then',
		'        output(1)',
		'    else',
		'        output(0)',
		'    elseif x < 0 then',
		'        output(-1)',
		'    endif',
		'endprogram',
	].join('\n');

	assert.ok(
		analyzeTeluDocument(afterElse, 'strict').some((i) => i.code === 'unexpected-else'),
		'elseif after else must be flagged as unexpected-else'
	);
});

runTest('QA round 3: for do, invalid char literals, and 2D array declaration + indexing', () => {
	const badForAndChars = [
		'program UjiRound3',
		'kamus',
		'    c : char',
		'algoritma',
		'    for do',
		'        output(1)',
		'    endfor',
		"    c <- '\\\"'",
		"    c <- '❤️'",
		'    output(c)',
		'endprogram',
	].join('\n');

	const issues = analyzeTeluDocument(badForAndChars, 'strict');
	assert.ok(
		issues.some((i) => i.code === 'invalid-for-header'),
		'for do without header must be flagged as invalid-for-header'
	);
	const charIssues = issues.filter((i) => i.code === 'invalid-char-literal');
	assert.equal(charIssues.length, 2, `expected 2 invalid-char-literal errors, got ${charIssues.length}`);

	// Valid quotes & single-codepoint emoji should pass with 0 issues
	const validChars = [
		'program ValidChar',
		'kamus',
		'    c : char',
		'algoritma',
		"    c <- '\"'",
		"    c <- '😀'",
		'    output(c)',
		'endprogram',
	].join('\n');
	assert.equal(analyzeTeluDocument(validChars, 'strict').length, 0);

	// 2D array declarations & comma indexing M[1, 1] + nested call M[idx(1, 2), 1] + 2D char array
	assert.equal(convertTeluTypeToGo('array [1..3, 1..3] of integer'), '[4][4]int');
	assert.equal(convertTeluTypeToGo('array [0..2, 0..3] of real'), '[3][4]float64');

	const matrixSrc = [
		'function idx(a, b : integer) -> integer',
		'algoritma',
		'    return a + b',
		'endfunction',
		'',
		'program UjiMatriks2D',
		'kamus',
		'    M : array [1..3, 1..3] of integer',
		'    C : array [1..2, 1..2] of char',
		'algoritma',
		'    M[1, 1] <- 7',
		'    M[idx(1, 2), 1] <- 9',
		"    C[1, 2] <- 'Z'",
		'    output(M[1, 1], M[idx(1, 2), 1], C[1, 2], C[1][2])',
		'endprogram',
	].join('\n');

	assert.equal(analyzeTeluDocument(matrixSrc, 'strict').length, 0);
	const go = convertPseudocodeToGo(matrixSrc);
	assert.ok(go.includes('var M [4][4]int'), `expected [4][4]int, got:\n${go}`);
	assert.ok(go.includes('var C [3][3]rune'), `expected [3][3]rune, got:\n${go}`);
	assert.ok(go.includes('M[1][1] = 7'), `expected M[1][1] = 7, got:\n${go}`);
	assert.ok(go.includes('M[idx(1, 2)][1] = 9'), `expected M[idx(1, 2)][1] = 9, got:\n${go}`);
	assert.ok(
		go.includes('fmt.Println(M[1][1], M[idx(1, 2)][1], string(C[1][2]), string(C[1][2]))'),
		`expected 2D char output wrapped with string(), got:\n${go}`
	);
	verifyGoProgram('2D matrix & char', go, '7 9 Z Z');
});

runTest('QA round 3b: M[i,j] inside parentheses/calls/conditions & char-literal for loop', () => {
	const src = [
		'function dua(v : integer) -> integer',
		'algoritma',
		'    return v * 2',
		'endfunction',
		'',
		'program UjiRound3b',
		'kamus',
		'    M : array [1..2, 1..2] of integer',
		'    x : integer',
		'    c : char',
		'algoritma',
		'    M[1,1] <- 3',
		'    M[2,2] <- 4',
		'    x <- (M[1,1] + M[2,2]) * 2',
		'    output(x)',
		'    x <- dua(M[1,1])',
		'    output(x)',
		'    output(dua(M[2,2]))',
		'    if (M[1,1] > 0) and (M[2,2] > 0) then',
		'        output("ok")',
		'    endif',
		"    for c <- 'a' to 'c' do { loop char }",
		'        output(c)',
		'    endfor',
		'endprogram',
	].join('\n');

	assert.equal(
		analyzeTeluDocument(src, 'strict').length,
		0,
		'char-literal for loop and parenthesized 2D indexing must pass strict linter with 0 issues'
	);

	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('x = (M[1][1] + M[2][2]) * 2'), `parenthesized M[i,j] must convert, got:\n${go}`);
	assert.ok(go.includes('x = dua(M[1][1])'), `call arg M[i,j] must convert, got:\n${go}`);
	assert.ok(go.includes('fmt.Println(dua(M[2][2]))'), `nested call arg M[i,j] must convert, got:\n${go}`);
	assert.ok(
		go.includes('if (M[1][1] > 0) && (M[2][2] > 0) {'),
		`condition parenthesized M[i,j] must convert, got:\n${go}`
	);
	assert.ok(go.includes("for c = 'a'; c <= 'c'; c++ {"), `char for loop must convert, got:\n${go}`);
	verifyGoProgram('QA round 3b', go, '14\n6\n8\nok\na\nb\nc');
});

runTest('UX polish: draft typing avoids instant red on program, detects missing <-, no duplicate snippets', () => {
	// 1. Draft typing: typing `program` or `program Hitung\nkamus\n  x : integer` should not flag unclosed program while typing
	const justStarted = 'program';
	assert.equal(
		analyzeTeluDocument(justStarted, 'strict', { isTypingDraft: true }).length,
		0,
		'typing `program` in draft mode should not immediately flag unclosed-block'
	);
	assert.ok(
		analyzeTeluDocument(justStarted, 'strict', { isTypingDraft: false }).some(
			(i) => i.code === 'unclosed-block'
		),
		'saving or opening incomplete `program` must still flag unclosed-block in strict mode'
	);

	const draftWithKamus = ['program Hitung', 'kamus', '    x : integer'].join('\n');
	assert.equal(
		analyzeTeluDocument(draftWithKamus, 'strict', { isTypingDraft: true }).length,
		0,
		'draft with program+kamus before algoritma should stay quiet while typing'
	);

	// 2. Missing `<-` detection: `y (x==2)` flagged, while procedure calls `y(...)` and `tukar(x, y)` stay valid
	const missingArrowSrc = [
		'procedure tukar(in/out a, b : integer)',
		'kamus',
		'    t : integer',
		'algoritma',
		'    t <- a',
		'    a <- b',
		'    b <- t',
		'endprocedure',
		'',
		'program UjiPanah',
		'kamus',
		'    x, a, b : integer',
		'    y : boolean',
		'algoritma',
		'    x <- 2',
		'    y (x==2)',
		'    z (x==2)',
		'    y <- (x == 2)',
		'    tukar(a, b)',
		'    panggilLuar(x)',
		'endprogram',
	].join('\n');

	const arrowIssues = analyzeTeluDocument(missingArrowSrc, 'strict');
	const missingAssign = arrowIssues.filter((i) => i.code === 'missing-assignment');
	assert.equal(
		missingAssign.length,
		2,
		`expected 2 missing-assignment errors (y (x==2) and z (x==2)), got: ${JSON.stringify(arrowIssues)}`
	);

	// Valid procedure call `y(...)` when y is NOT declared as a variable must remain allowed
	const validProcCall = [
		'program UjiProc',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- 2',
		'    y(x)',
		'endprogram',
	].join('\n');
	assert.equal(
		analyzeTeluDocument(validProcCall, 'strict').length,
		0,
		'procedure call y(x) must remain valid when y is not a variable'
	);

	// 3. No duplicate snippets between snippets/telu-pseudo.json (Orang 1) and src/rules/teluSyntax.ts (Orang 2)
	const snippetsPath = path.resolve(__dirname, '..', '..', 'snippets', 'telu-pseudo.json');
	const snippetJson = JSON.parse(fs.readFileSync(snippetsPath, 'utf8')) as Record<
		string,
		{ prefix: string | string[] }
	>;
	const jsonPrefixes = new Set<string>();
	for (const def of Object.values(snippetJson)) {
		const prefixes = Array.isArray(def.prefix) ? def.prefix : [def.prefix];
		for (const p of prefixes) {
			jsonPrefixes.add(p.toLowerCase());
		}
	}
	const duplicatedSnippets = ALL_SYNTAX_ENTRIES.filter(
		(e) => e.snippet && jsonPrefixes.has(e.keyword.toLowerCase())
	).map((e) => e.keyword);
	assert.deepEqual(
		duplicatedSnippets,
		[],
		`teluSyntax.ts must not duplicate snippets already defined in snippets/telu-pseudo.json: ${duplicatedSnippets.join(', ')}`
	);
});

runTest('QA round 4: malformed lines, undeclared vars in RHS/output/if, delimiters/quotes/T[]/trailing-op/until', () => {
	const badLines = [
		'program UjiSalah',
		'kamus',
		'    x, b : integer',
		'algoritma',
		'    x 5',
		'    x -> 5',
		'    x < - 5',
		'    x <-',
		'    5 <- x',
		'    b (x==2)',
		'    u 5',
		'endprogram',
	].join('\n');

	const badIssues = analyzeTeluDocument(badLines, 'strict');
	const badLinesWithErrors = new Set(badIssues.filter((i) => i.severity === 'error').map((i) => i.line));
	// Lines 4..10 are all 7 broken statements
	for (const lineNo of [4, 5, 6, 7, 8, 9, 10]) {
		assert.ok(
			badLinesWithErrors.has(lineNo),
			`expected error on line ${lineNo}, got issues: ${JSON.stringify(badIssues)}`
		);
	}

	const undeclaredExprs = [
		'program UjiUndeclared',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- kanan + 1',
		'    output(cetakBelumAda)',
		'    if kondisiBelumAda > 0 then',
		'        output(x)',
		'    endif',
		'endprogram',
	].join('\n');

	const undIssues = analyzeTeluDocument(undeclaredExprs, 'strict').filter(
		(i) => i.code === 'undeclared-variable'
	);
	const undMsgs = undIssues.map((i) => i.message).join('\n');
	assert.ok(undMsgs.includes("'kanan'"), `should flag RHS undeclared var 'kanan': ${undMsgs}`);
	assert.ok(
		undMsgs.includes("'cetakBelumAda'"),
		`should flag output() undeclared var 'cetakBelumAda': ${undMsgs}`
	);
	assert.ok(
		undMsgs.includes("'kondisiBelumAda'"),
		`should flag if condition undeclared var 'kondisiBelumAda': ${undMsgs}`
	);

	const syntaxDelims = [
		'program UjiDelim',
		'kamus',
		'    T : array [1..5] of integer',
		'    x : integer',
		'algoritma',
		'    x <- 1',
		'    output("kutip tak tutup)',
		'    output((x)',
		'    T[] <- 1',
		'    x <- 5 +',
		'    if x > then',
		'        output(x)',
		'    endif',
		'    repeat',
		'        x <- x + 1',
		'    until',
		'endprogram',
	].join('\n');

	const delimCodes = new Set(analyzeTeluDocument(syntaxDelims, 'strict').map((i) => i.code));
	assert.ok(delimCodes.has('unclosed-string'), 'should flag unclosed double quote');
	assert.ok(delimCodes.has('unbalanced-delimiter'), 'should flag unbalanced parenthesis');
	assert.ok(delimCodes.has('empty-subscript'), 'should flag empty T[] subscript');
	assert.ok(delimCodes.has('trailing-operator'), 'should flag trailing operator at EOL / condition');
	assert.ok(delimCodes.has('missing-condition'), 'should flag until without condition');

	// Valid negative comparison inside assignment `ok <- x < -5` must NOT trigger spaced-arrow error
	const validNegCmp = [
		'program UjiNeg',
		'kamus',
		'    x : integer',
		'    ok : boolean',
		'algoritma',
		'    x <- -10',
		'    ok <- x < -5',
		'    output(ok)',
		'endprogram',
	].join('\n');
	assert.equal(analyzeTeluDocument(validNegCmp, 'strict').length, 0);
});

runTest('QA round 4: Go reserved words (range, func, fmt) auto-renamed and compile cleanly', () => {
	const reservedSrc = [
		'procedure tambah(in/out range : integer)',
		'algoritma',
		'    range <- range + 1',
		'endprocedure',
		'',
		'program UjiReservedGo',
		'kamus',
		'    range, func, fmt : integer',
		'algoritma',
		'    range <- 10',
		'    func <- 20',
		'    fmt <- range + func',
		'    tambah(range)',
		'    output("range func fmt", range, func, fmt)',
		'endprogram',
	].join('\n');

	assert.equal(analyzeTeluDocument(reservedSrc, 'strict').length, 0);
	const go = convertPseudocodeToGo(reservedSrc);
	assert.ok(go.includes('func tambah(range_ *int) {'), `expected range_ pointer param, got:\n${go}`);
	assert.ok(go.includes('var range_, func_, fmt_ int'), `expected sanitized vars, got:\n${go}`);
	assert.ok(
		go.includes('fmt.Println("range func fmt", range_, func_, fmt_)'),
		`string literal must stay verbatim while vars rename, got:\n${go}`
	);
	verifyGoProgram('Go reserved idents', go, 'range func fmt 11 20 30');
});

runTest('QA round 4b: nested/spaced array LHS (T[T[T[1]]], T [1]) & scientific notation (1e5)', () => {
	const src = [
		'program UjiNestedDanSci',
		'kamus',
		'    T : array [1..5] of integer',
		'    r : real',
		'algoritma',
		'    T [1] <- 2',
		'    T[T[1]] <- 3',
		'    T[T[T[1]]] <- 9',
		'    r <- 1e5 + 1.5e-1',
		'    output(T[1], T[2], T[3], r)',
		'endprogram',
	].join('\n');

	assert.equal(
		analyzeTeluDocument(src, 'strict').length,
		0,
		`expected 0 issues for T[T[T[1]]], T [1], and 1e5, got: ${JSON.stringify(analyzeTeluDocument(src, 'strict'))}`
	);
	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('T [1] = 2') || go.includes('T[1] = 2'), `expected T [1] assignment, got:\n${go}`);
	assert.ok(go.includes('T[T[1]] = 3'), `expected T[T[1]] = 3, got:\n${go}`);
	assert.ok(go.includes('T[T[T[1]]] = 9'), `expected T[T[T[1]]] = 9, got:\n${go}`);
	assert.ok(go.includes('r = 1e5 + 1.5e-1'), `expected scientific notation, got:\n${go}`);
	verifyGoProgram('nested LHS & sci notation', go, '2 3 9 100000.15');
});

runTest('QA round 4c: incomplete/malformed scientific notation exponents rejected by linter', () => {
	const invalidExponents = [
		'1e',
		'1E',
		'1.5e',
		'1.e',
		'1e+',
		'1e-',
		'1e + 2',
		'1e- 2',
		'1e+ 2',
		'1e -2',
		'1e+a',
		'1e-x',
		'1e5e2',
		'1e+2e3',
		'1e-2.5',
		'1e5.2',
		'1e5a',
	];

	for (const lit of invalidExponents) {
		const doc = [
			'program UjiExp',
			'kamus',
			'    r : real',
			'algoritma',
			`    r <- ${lit}`,
			'    output(r)',
			'endprogram',
		].join('\n');
		const issues = analyzeTeluDocument(doc, 'strict');
		assert.ok(
			issues.some((i) => i.code === 'invalid-number-literal'),
			`expected invalid-number-literal for '${lit}', got: ${JSON.stringify(issues)}`
		);
	}

	const validExponents = ['1e5', '1E5', '1.5e-3', '1.5E+4', '1.e2', '0e0', '.5e2'];
	for (const lit of validExponents) {
		const doc = [
			'program UjiExpValid',
			'kamus',
			'    r : real',
			'algoritma',
			`    r <- ${lit}`,
			'    output(r)',
			'endprogram',
		].join('\n');
		const issues = analyzeTeluDocument(doc, 'strict');
		assert.equal(
			issues.length,
			0,
			`expected 0 issues for valid '${lit}', got: ${JSON.stringify(issues)}`
		);
	}
});

runTest('diagnostics QA round 2b: semicolon kamus typo, inline elseif, zero-arg proc call without algoritma', () => {
	const semiKamus = [
		'program UjiSemi',
		'kamus',
		'    x = integer; y : integer',
		'algoritma',
		'    y <- 1',
		'endprogram',
	].join('\n');

	const semiIssues = analyzeTeluDocument(semiKamus, 'strict');
	assert.ok(
		semiIssues.some((i) => i.code === 'invalid-declaration'),
		'should flag x = integer in semicolon-separated kamus line'
	);
	assert.ok(
		!semiIssues.some((i) => i.code === 'undeclared-variable'),
		'valid y : integer on same line must still register y'
	);

	const inlineElseIf = [
		'program UjiElseIf',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- -1',
		'    if x > 0 then',
		'        output("positif")',
		'    elseif x < 0 then output("negatif")',
		'    endif',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		const issues = analyzeTeluDocument(inlineElseIf, mode);
		assert.ok(
			issues.some((i) => i.code === 'inline-block'),
			`${mode}: inline elseif must be flagged as inline-block`
		);
	}

	const relaxedProcNoAlgo = [
		'procedure Cetak',
		'algoritma',
		'    output("hi")',
		'endprocedure',
		'',
		'program UjiRelaxed',
		'kamus',
		'    x : integer',
		'    Cetak',
	].join('\n');

	const relaxedIssues = analyzeTeluDocument(relaxedProcNoAlgo, 'relaxed');
	assert.ok(
		relaxedIssues.some((i) => i.code === 'missing-algoritma'),
		'relaxed mode without endprogram must flag zero-arg procedure call Cetak as missing-algoritma'
	);
});

runTest('converter: converts 01_konversi_suhu.alg cleanly', () => {
	const src = fs.readFileSync(path.join(examplesDir, '01_konversi_suhu.alg'), 'utf8');
	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('package main'));
	assert.ok(go.includes('import "fmt"'));
	assert.ok(go.includes('const OFFSET_KELVIN float64 = 273.15'));
	assert.ok(go.includes('var celcius, reamur, fahrenheit, kelvin float64'));
	assert.ok(go.includes('fmt.Scan(&celcius)'));
	assert.ok(go.includes('fmt.Println(reamur, fahrenheit, kelvin)'));
	verifyGoProgram('01_konversi_suhu.alg', go);
});

runTest('converter: converts 02_percabangan_perulangan.alg cleanly', () => {
	const src = fs.readFileSync(path.join(examplesDir, '02_percabangan_perulangan.alg'), 'utf8');
	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('for i = 1; i <= n; i++ {'));
	assert.ok(go.includes('if x % 2 == 0 && x > 0 {'));
	assert.ok(go.includes('} else if x < 0 {'));
	assert.ok(go.includes('for jumlahGenap > 0 {'));
	assert.ok(go.includes('for selesai := false; !selesai; {'));
	assert.ok(go.includes('if n > 0 {\n\t\t\tselesai = true'));
	assert.ok(!go.includes('break'), 'repeat-until conversion must not use break');
	verifyGoProgram('02_percabangan_perulangan.alg', go);
});

runTest('converter: converts 03_subprogram_struct_array.alg with pointers & TODO fallback', () => {
	const src = fs.readFileSync(
		path.join(examplesDir, '03_subprogram_struct_array.alg'),
		'utf8'
	);
	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('const NMAX int = 100'));
	assert.ok(go.includes('type Mhs struct {'));
	assert.ok(go.includes('type tabMhs [NMAX]Mhs'));
	assert.ok(go.includes('func tukar(a, b *int) {'));
	assert.ok(go.includes('*a = *b'));
	assert.ok(go.includes('func cariIndex(T tabMhs, n int, targetNim int) int {'));
	assert.ok(go.includes('tukar(&x, &y)'));
	assert.ok(go.includes('// TODO: Tampilkan ringkasan akhir ke layar'));
	verifyGoProgram('03_subprogram_struct_array.alg', go);
});

runTest('ALPRO 1&2 real-world fixes: struct trailing commas, real/int promotion, multiline headers, pointer for-bounds', () => {
	const src = [
		'constant NMAX : integer = 10',
		'type Produk <',
		'    nama : string,',
		'    harga : integer,',
		'>',
		'type tabInt : array [0..NMAX-1] of integer',
		'',
		'procedure pisahArray(in A : tabInt, in nA : integer,',
		'                     out P : tabInt, out nP : integer,',
		'                     out Q : tabInt, out nQ : integer)',
		'kamus',
		'    i : integer',
		'algoritma',
		'    nP <- 0',
		'    nQ <- 0',
		'    for i <- 0 to nA - 1 do',
		'        if A[i] > 0 then',
		'            P[nP] <- A[i]',
		'            nP <- nP + 1',
		'        else',
		'            Q[nQ] <- A[i]',
		'            nQ <- nQ + 1',
		'        endif',
		'    endfor',
		'endprocedure',
		'',
		'procedure hapusElemen(in/out T : tabInt, in/out N : integer, in idx : integer)',
		'kamus',
		'    i : integer',
		'algoritma',
		'    for i <- idx to N - 2 do',
		'        T[i] <- T[i + 1]',
		'    endfor',
		'    N <- N - 1',
		'endprocedure',
		'',
		'function rataRata(total : real,',
		'                  N : integer) -> real',
		'kamus',
		'algoritma',
		'    return total / N',
		'endfunction',
		'',
		'program UjiAlpro25',
		'kamus',
		'    A, P, Q : tabInt',
		'    nA, nP, nQ : integer',
		'    total, avg : real',
		'    item : Produk',
		'algoritma',
		'    item.nama <- "Buku"',
		'    item.harga <- 10',
		'    A[0] <- 5',
		'    A[1] <- -2',
		'    A[2] <- 8',
		'    nA <- 3',
		'    pisahArray(A, nA, P, nP, Q, nQ)',
		'    hapusElemen(A, nA, 1)',
		'    total <- 15.0',
		'    avg <- total / nA',
		'    output(item.nama, nP, nQ, nA, A[1], avg, rataRata(total, nP))',
		'endprogram',
	].join('\n');

	const strictIssues = analyzeTeluDocument(src, 'strict');
	assert.deepEqual(
		strictIssues,
		[],
		`Valid ALPRO 1&2 code with multiline headers & struct commas must have 0 issues, got: ${JSON.stringify(strictIssues)}`
	);

	const go = convertPseudocodeToGo(src);
	assert.ok(!/,\s*\n/.test(go.slice(go.indexOf('type Produk'), go.indexOf('}') + 1)), `Struct must not keep trailing commas:\n${go}`);
	assert.ok(go.includes('func pisahArray(A tabInt, nA int, P *tabInt, nP *int, Q *tabInt, nQ *int) {'), `Multiline proc header must convert cleanly:\n${go}`);
	assert.ok(go.includes('pisahArray(A, nA, &P, &nP, &Q, &nQ)'), `Multiline proc call must pass & for out params:\n${go}`);
	assert.ok(go.includes('for i = idx; i <= *N - 2; i++ {'), `Pointer param N in for bound must deref:\n${go}`);
	assert.ok(go.includes('return total / float64(N)'), `real / int in return must cast int to float64:\n${go}`);
	assert.ok(go.includes('avg = total / float64(nA)'), `real / int in assignment must cast int to float64:\n${go}`);
	verifyGoProgram('ALPRO 1&2 real-world fixes', go, 'Buku 2 1 2 8 7.5 7.5');

	// Genuinely unclosed multi-line procedure header must still report unbalanced-delimiter
	const unclosedProc = [
		'procedure rusak(in a : integer,',
		'                in b : integer',
		'kamus',
		'algoritma',
		'    output(a)',
		'endprocedure',
	].join('\n');
	const unclosedIssues = analyzeTeluDocument(unclosedProc, 'strict');
	assert.ok(
		unclosedIssues.some((i) => i.code === 'unbalanced-delimiter'),
		`Unclosed multiline procedure header must still flag unbalanced-delimiter, got: ${JSON.stringify(unclosedIssues)}`
	);
});

runTest('audit 11e84fb fixes: real division `/` preserves fraction before float64 cast & m1.email field access', () => {
	const src = [
		'type Akun <',
		'    email : string,',
		'    e5 : integer',
		'>',
		'',
		'program UjiAudit11e84fb',
		'kamus',
		'    r, avg1, avg2, avg3 : real',
		'    n : integer',
		'    m1 : Akun',
		'algoritma',
		'    r <- 7.5',
		'    n <- 2',
		'    avg1 <- r + (5 / n)',
		'    avg2 <- r + (5 div n)',
		'    avg3 <- r + (5 / 2)',
		'    m1.email <- "user@telkomuniversity.ac.id"',
		'    m1.e5 <- 42',
		'    output(avg1, avg2, avg3)',
		'    output(5 / n, 5 div n)',
		'    if (5 / n) > 2 then',
		'        output(m1.email, m1.e5)',
		'    endif',
		'endprogram',
	].join('\n');

	const strictIssues = analyzeTeluDocument(src, 'strict');
	assert.deepEqual(
		strictIssues,
		[],
		`m1.email / m1.e5 and real division must have 0 strict issues, got: ${JSON.stringify(strictIssues)}`
	);

	const go = convertPseudocodeToGo(src);
	assert.ok(
		go.includes('avg1 = r + (5 / float64(n))'),
		`r + (5 / n) must divide as float64 before adding, got:\n${go}`
	);
	assert.ok(
		go.includes('avg2 = r + float64(5 / n)'),
		`r + (5 div n) must keep integer div before float64 cast, got:\n${go}`
	);
	assert.ok(
		go.includes('avg3 = r + (float64(5) / 2)'),
		`r + (5 / 2) must divide as float64, got:\n${go}`
	);
	verifyGoProgram(
		'audit 11e84fb real division & m1.email',
		go,
		'10 9.5 10\n2.5 2\nuser@telkomuniversity.ac.id 42'
	);
});

runTest('converter: constant real division preserves fractional value while div stays integer', () => {
	const src = [
		'constant N : integer = 5',
		'constant K : real = 5 / 2',
		'constant HALF_N : real = N / 2',
		'constant KD : real = 5 div 2',
		'constant KD_N : real = N div 2',
		'constant KI : integer = 5 div 2',
		'',
		'program UjiConstDiv',
		'kamus',
		'algoritma',
		'    output(K, HALF_N, KD, KD_N, KI)',
		'endprogram',
	].join('\n');

	const strictIssues = analyzeTeluDocument(src, 'strict');
	assert.deepEqual(strictIssues, [], `constant real division must have 0 strict issues, got: ${JSON.stringify(strictIssues)}`);

	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('const K float64 = float64(5) / 2'), `constant K : real = 5 / 2 must use float64(5) / 2, got:\n${go}`);
	assert.ok(go.includes('const HALF_N float64 = float64(N) / 2'), `constant HALF_N : real = N / 2 must use float64(N) / 2, got:\n${go}`);
	verifyGoProgram('constant real division', go, '2.5 2.5 2 2 2');
});

runTest('diagnostics: validates struct declarations (missing colon/type, duplicate field, unknown type, missing < or >)', () => {
	// Valid structs: multiline with commas, inline with semicolons/commas, forward-referenced type, nested array, comments
	const validStructs = [
		'type Tim <',
		'    { anggota tim }',
		'    ketua : Anggota, // forward ref',
		'    skor : array [1..3, 1..3] of integer,',
		'>',
		'type Anggota <',
		'    nama, nim : string',
		'    ipk : real',
		'>',
		'type Titik < x : real, y : real >',
		'type Ringkas < a : integer; b : boolean >',
		'type tabAnggota : array [0..9] of Anggota',
		'',
		'program UjiStructValid',
		'kamus',
		'    t : Tim',
		'    p : Titik',
		'    r : Ringkas',
		'algoritma',
		'    t.ketua.nama <- "Ani"',
		'    p.x <- 1.5',
		'    r.b <- true',
		'    output(t.ketua.nama, p.x, r.b)',
		'endprogram',
	].join('\n');
	assert.deepEqual(
		analyzeTeluDocument(validStructs, 'strict'),
		[],
		'Valid structs (commas, inline, forward refs, arrays, comments) must have 0 strict issues'
	);

	// 1. Missing colon or missing type
	const missingColon = ['type Mhs <', '    nama string', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(missingColon, 'strict').some((i) => i.code === 'invalid-struct-field'),
		'Struct field without colon must be flagged'
	);

	const missingType = ['type Mhs <', '    nama :', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(missingType, 'strict').some((i) => i.code === 'invalid-struct-field'),
		'Struct field without type after colon must be flagged'
	);

	const missingName = ['type Mhs <', '    : string', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(missingName, 'strict').some((i) => i.code === 'invalid-struct-field'),
		'Struct field without name before colon must be flagged'
	);

	const wrongEqSep = ['type Mhs <', '    nama = string', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(wrongEqSep, 'strict').some((i) => i.code === 'invalid-struct-field'),
		'Struct field with = instead of : must be flagged'
	);

	// 2. Duplicate fields (across lines, same line, inline)
	const dupMulti = ['type Mhs <', '    nama : string', '    nama : integer', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(dupMulti, 'strict').some((i) => i.code === 'duplicate-struct-field'),
		'Duplicate struct field across lines must be flagged'
	);

	const dupSameLine = ['type Mhs <', '    nama, nama : string', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(dupSameLine, 'strict').some((i) => i.code === 'duplicate-struct-field'),
		'Duplicate struct field on same line must be flagged'
	);

	const dupInline = 'type Mhs < x : real; x : integer >';
	assert.ok(
		analyzeTeluDocument(dupInline, 'strict').some((i) => i.code === 'duplicate-struct-field'),
		'Duplicate struct field inline must be flagged'
	);

	// 3. Typo / unknown data types (in field, array element, type alias)
	const typoType = ['type Mhs <', '    umur : integr', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(typoType, 'strict').some((i) => i.code === 'unknown-type'),
		'Typo type in struct field must be flagged as unknown-type'
	);

	const typoArrayElem = ['type Mhs <', '    nilai : array [1..5] of flaot', '>'].join('\n');
	assert.ok(
		analyzeTeluDocument(typoArrayElem, 'strict').some((i) => i.code === 'unknown-type'),
		'Typo element type in struct array field must be flagged as unknown-type'
	);

	const typoAlias = 'type tabSalah : array [0..9] of strng';
	assert.ok(
		analyzeTeluDocument(typoAlias, 'strict').some((i) => i.code === 'unknown-type'),
		'Typo element type in type alias must be flagged as unknown-type'
	);

	// 4. Missing opening `<` or missing closing `>`
	const missingOpen = ['type Mhs', '    nama : string', '>'].join('\n');
	const missingOpenCodes = new Set(analyzeTeluDocument(missingOpen, 'strict').map((i) => i.code));
	assert.ok(
		missingOpenCodes.has('invalid-type-declaration') && missingOpenCodes.has('unexpected-struct-close'),
		`Missing '<' must flag invalid-type-declaration & unexpected-struct-close, got: ${[...missingOpenCodes]}`
	);

	const missingOpenInline = 'type Mhs nama : string >';
	assert.ok(
		analyzeTeluDocument(missingOpenInline, 'strict').some((i) => i.code === 'invalid-type-declaration'),
		'Inline struct missing < must flag invalid-type-declaration'
	);

	const missingCloseEof = ['type Mhs <', '    nama : string'].join('\n');
	assert.ok(
		analyzeTeluDocument(missingCloseEof, 'strict').some((i) => i.code === 'unclosed-struct'),
		'Struct missing > at EOF must flag unclosed-struct'
	);

	const missingCloseBeforeProg = [
		'type Mhs <',
		'    nama : string',
		'program Uji',
		'kamus',
		'    m : Mhs',
		'algoritma',
		'    m.nama <- "A"',
		'endprogram',
	].join('\n');
	assert.ok(
		analyzeTeluDocument(missingCloseBeforeProg, 'strict').some((i) => i.code === 'unclosed-struct'),
		'Struct missing > before program must flag unclosed-struct'
	);
});

runTest('diagnostics: validates malformed mathematical expressions (n * * r, r / (n + ), r + (5 div), etc.)', () => {
	const invalidExprCases = [
		'avg <- n * * r',
		'avg <- r / (n + )',
		'avg <- r + (5 div)',
		'avg <- r + (5 mod)',
		'avg <- () + 1',
		'avg <- * 5',
		'avg <- n / / 2',
		'avg <- r + (* 2)',
		'avg <- 2(n + 1)',
		'avg <- n r',
		'output(r / (n + ))',
		'output(n, )',
		'if (n + ) > 0 then',
	];

	for (const badStmt of invalidExprCases) {
		const extraClose = badStmt.startsWith('if ') ? '\n        output(n)\n    endif' : '';
		const doc = [
			'program UjiExprSalah',
			'kamus',
			'    r, avg : real',
			'    n : integer',
			'algoritma',
			'    r <- 7.5',
			'    n <- 2',
			`    ${badStmt}${extraClose}`,
			'endprogram',
		].join('\n');
		const issues = analyzeTeluDocument(doc, 'strict');
		assert.ok(
			issues.some((i) => i.code === 'invalid-expression' || i.code === 'trailing-operator'),
			`Expected invalid-expression for '${badStmt}', got: ${JSON.stringify(issues)}`
		);
	}

	// Malformed `for` bound and `constant` expression
	const badForDoc = [
		'program UjiForExpr',
		'kamus',
		'    i, N : integer',
		'algoritma',
		'    N <- 5',
		'    for i <- 1 to N + do',
		'        output(i)',
		'    endfor',
		'endprogram',
	].join('\n');
	assert.ok(
		analyzeTeluDocument(badForDoc, 'strict').some((i) => i.code === 'invalid-expression'),
		'for bound ending with dangling operator must flag invalid-expression'
	);

	const badConstDoc = [
		'constant K : real = 5 * * 2',
		'program UjiConstExpr',
		'kamus',
		'algoritma',
		'    output(K)',
		'endprogram',
	].join('\n');
	assert.ok(
		analyzeTeluDocument(badConstDoc, 'strict').some((i) => i.code === 'invalid-expression'),
		'Malformed constant expression must flag invalid-expression'
	);

	// Valid tricky expressions must stay at 0 issues
	const validExprDoc = [
		'program UjiExprValid',
		'kamus',
		'    r, avg : real',
		'    n : integer',
		'    ok : boolean',
		'algoritma',
		'    r <- -7.5',
		'    n <- 2',
		'    avg <- r + (5 / n) * -1',
		'    ok <- (n < -5) or (not (n == 0))',
		'    output(avg, ok, 1.5e-3)',
		'endprogram',
	].join('\n');
	assert.deepEqual(
		analyzeTeluDocument(validExprDoc, 'strict'),
		[],
		'Valid unary signs, not, scientific notation, and compound expressions must have 0 issues'
	);
});

runTest('exam mode snippets: snippets loaded dynamically from snippets/telu-pseudo.json and removed from declarative contributes.snippets', () => {
	const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
		contributes?: { snippets?: unknown };
	};
	assert.equal(
		pkg.contributes?.snippets,
		undefined,
		'package.json must not register declarative contributes.snippets so Exam Mode suppresses all snippets'
	);

	const snippetsPath = path.resolve(__dirname, '..', '..', 'snippets', 'telu-pseudo.json');
	const defs = loadSnippetDefs(snippetsPath);
	const prefixes = new Set(defs.map((d) => d.prefix));
	for (const expected of [
		'prog',
		'program',
		'struct',
		'type',
		'proc',
		'procedure',
		'func',
		'function',
		'if',
		'ifelse',
		'ifelseif',
		'elif',
		'elseif',
		'for',
		'while',
		'repeat',
		'isfs',
	]) {
		assert.ok(prefixes.has(expected), `Expected snippet prefix '${expected}' to be loaded`);
	}
	const progSnippet = defs.find((d) => d.prefix === 'prog');
	assert.ok(progSnippet && progSnippet.body.includes('endprogram'), 'prog snippet body must be preserved');
	assert.deepEqual(loadSnippetDefs(path.join(snippetsPath, 'nonexistent.json')), []);
});

runTest('O2-47: VS Code word-based suggestions default to off for Tel-U pseudocode', () => {
	const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
	assert.equal(
		pkg.contributes?.configurationDefaults?.['[telu-pseudo]']?.['editor.wordBasedSuggestions'],
		'off'
	);
});

runTest('audit 38c9ae5 fix 1: unified assignment validation for =, <-, and ← while preserving comparisons', () => {
	const invalidTemplates: { tpl: string; expectedCodes: string[] }[] = [
		{ tpl: '5 OP x', expectedCodes: ['invalid-assignment-lhs'] },
		{ tpl: 'x + 1 OP 2', expectedCodes: ['invalid-assignment-lhs'] },
		{ tpl: 'x OP 5 * * 2', expectedCodes: ['invalid-expression'] },
		{ tpl: 'x OP (5 + )', expectedCodes: ['invalid-expression'] },
		{ tpl: 'x OP', expectedCodes: ['incomplete-assignment'] },
		{ tpl: 'x OP (5 div)', expectedCodes: ['invalid-expression'] },
		{ tpl: 'x OP 5 1', expectedCodes: ['invalid-expression'] },
		{ tpl: 'y OP 1', expectedCodes: ['undeclared-variable'] },
		{ tpl: 'T[i + ] OP 5', expectedCodes: ['invalid-expression'] },
	];

	for (const op of ['=', '<-', '←'] as const) {
		for (const mode of ['strict', 'relaxed'] as const) {
			for (const { tpl, expectedCodes } of invalidTemplates) {
				const stmt = tpl.replace('OP', op);
				const doc = [
					'program UjiAssignParity',
					'kamus',
					'    x, i : integer',
					'    T : array [1..5] of integer',
					'algoritma',
					'    x <- 1',
					'    i <- 1',
					`    ${stmt}`,
					'    output(x)',
					'endprogram',
				].join('\n');
				const issues = analyzeTeluDocument(doc, mode);
				assert.ok(
					issues.some((iss) => expectedCodes.includes(iss.code)),
					`[${mode}] '${stmt}' expected one of [${expectedCodes.join(', ')}], got: ${JSON.stringify(issues)}`
				);
			}
		}
	}

	// Valid `=` assignments & comparison operators must have 0 issues in both strict and relaxed modes
	const validDoc = [
		'function cek(a, b : integer) -> boolean',
		'kamus',
		'algoritma',
		'    return a == b',
		'endfunction',
		'',
		'function cekRelax(a, b : integer) -> boolean',
		'kamus',
		'algoritma',
		'    return a = b',
		'endfunction',
		'',
		'program UjiValidEqAndCmp',
		'kamus',
		'    x, y : integer',
		'    ok : boolean',
		'    T : array [1..5] of integer',
		'algoritma',
		'    x = 5',
		'    y <- 2',
		'    T[1] = x + y',
		'    ok = (x == y)',
		'    ok = x != y',
		'    ok = x <= y',
		'    ok = x >= y',
		'    ok = x < -5',
		'    ok <- x = y',
		'    if x == 5 and y != 0 then',
		'        output(ok, x == y, cek(x, y), cekRelax(x, y))',
		'    else if x = 2 then',
		'        output(x)',
		'    endif',
		'    while x >= 10 do',
		'        x = x - 1',
		'    endwhile',
		'    repeat',
		'        y = y + 1',
		'    until y >= 3',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		assert.deepEqual(
			analyzeTeluDocument(validDoc, mode),
			[],
			`[${mode}] valid = assignments & comparisons must have 0 issues`
		);
	}

	// Bare comparison statement on its own line in algoritma must still be flagged
	const bareCmp = [
		'program UjiBareCmp',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- 1',
		'    x == 2',
		'endprogram',
	].join('\n');
	assert.ok(
		analyzeTeluDocument(bareCmp, 'strict').length > 0,
		'Bare comparison statement `x == 2` in algoritma must be flagged'
	);
});

runTest('audit 38c9ae5 fix 2: inlineSuggest policy multi-root toggle recovery, manual false/true, and global backup', () => {
	// Simulator mirroring VS Code's Global / Workspace / WorkspaceFolder config & backup stores
	interface SimState {
		globalLang: boolean | undefined;
		wsLang: boolean | undefined;
		folderALang: boolean | undefined;
		globalBackup: InlineSuggestBackup | undefined;
		wsBackup: InlineSuggestBackup | undefined;
		folderABackup: InlineSuggestBackup | undefined;
		globalMode: 'practice' | 'exam' | undefined;
		wsMode: 'practice' | 'exam' | undefined;
		folderAMode: 'practice' | 'exam' | undefined;
	}

	const effectiveA = (s: SimState): boolean =>
		s.folderALang ?? s.wsLang ?? s.globalLang ?? true;
	const effectiveB = (s: SimState): boolean => s.wsLang ?? s.globalLang ?? true;

	const syncAll = (s: SimState): void => {
		// 1. Global
		const gMode: 'practice' | 'exam' = s.globalMode === 'exam' ? 'exam' : 'practice';
		if (gMode === 'exam' || s.globalBackup !== undefined) {
			const p = planInlineSuggestSync({
				mode: gMode,
				target: 'global',
				currentAtTarget: s.globalLang,
				backup: s.globalBackup,
				parentIsExam: false,
				parentNonExamEffective: true,
			});
			if (p.writeBackup) {
				s.globalBackup = p.nextBackup;
			}
			if (p.writeConfig) {
				s.globalLang = p.nextConfigValue;
			}
		}
		// 2. Workspace
		const wMode: 'practice' | 'exam' = s.wsMode === 'exam' ? 'exam' : 'practice';
		if (wMode === 'exam' || s.wsBackup !== undefined) {
			const p = planInlineSuggestSync({
				mode: wMode,
				target: 'workspace',
				currentAtTarget: s.wsLang,
				backup: s.wsBackup,
				parentIsExam: s.globalMode === 'exam',
				parentNonExamEffective: resolveParentNonExamEffective({
					globalBackup: s.globalBackup,
					globalLanguageValue: s.globalLang,
					defaultValue: true,
				}),
			});
			if (p.writeBackup) {
				s.wsBackup = p.nextBackup;
			}
			if (p.writeConfig) {
				s.wsLang = p.nextConfigValue;
			}
		}
		// 3. Folder A (explicit override)
		if (s.folderAMode !== undefined || s.folderABackup !== undefined) {
			const parentMode = s.wsMode ?? s.globalMode;
			const p = planInlineSuggestSync({
				mode: s.folderAMode ?? (parentMode === 'exam' ? 'exam' : 'practice'),
				target: 'workspaceFolder',
				currentAtTarget: s.folderALang,
				backup: s.folderABackup,
				parentIsExam: parentMode === 'exam',
				parentNonExamEffective: resolveParentNonExamEffective({
					wsBackup: s.wsBackup,
					wsLanguageValue: s.wsLang,
					globalBackup: s.globalBackup,
					globalLanguageValue: s.globalLang,
					defaultValue: true,
				}),
			});
			if (p.writeBackup) {
				s.folderABackup = p.nextBackup;
			}
			if (p.writeConfig) {
				s.folderALang = p.nextConfigValue;
			}
		}
	};

	// Scenario 1: Workspace = Exam, Folder A = Practice (default undefined), 2x toggle Practice->Exam->Practice + 4x tab switches
	const s1: SimState = {
		globalLang: true,
		wsLang: undefined,
		folderALang: undefined,
		globalBackup: undefined,
		wsBackup: undefined,
		folderABackup: undefined,
		globalMode: undefined,
		wsMode: 'exam',
		folderAMode: 'practice',
	};
	syncAll(s1);
	assert.equal(effectiveA(s1), true, 'Folder A Practice must be true while Workspace is Exam');
	assert.equal(effectiveB(s1), false, 'Folder B inheriting Workspace Exam must be false');
	// 4x repeated tab switches without changing mode
	for (let k = 0; k < 4; k++) {
		syncAll(s1);
		assert.equal(effectiveA(s1), true, `Visit ${k + 1} to Folder A must remain true`);
		assert.equal(effectiveB(s1), false, `Visit ${k + 1} to Folder B must remain false`);
	}
	// 2 cycles of toggle Practice -> Exam -> Practice on Folder A
	for (let cycle = 1; cycle <= 2; cycle++) {
		s1.folderAMode = 'exam';
		syncAll(s1);
		assert.equal(effectiveA(s1), false, `Cycle ${cycle}: Folder A Exam must be false`);
		assert.equal(effectiveB(s1), false, `Cycle ${cycle}: Folder B must remain false`);

		s1.folderAMode = 'practice';
		syncAll(s1);
		assert.equal(effectiveA(s1), true, `Cycle ${cycle}: Folder A back to Practice must recover to true`);
		assert.equal(effectiveB(s1), false, `Cycle ${cycle}: Folder B must still follow Workspace Exam (false)`);
	}
	// Parent Workspace returns to Practice -> Folder A override cleanly restored to undefined
	s1.wsMode = 'practice';
	syncAll(s1);
	assert.equal(s1.folderALang, undefined, 'Folder A override must be cleaned up when parent leaves Exam');
	assert.equal(s1.folderABackup, undefined, 'Folder A backup must be cleared when parent leaves Exam');
	assert.equal(effectiveA(s1), true);
	assert.equal(effectiveB(s1), true);

	// Scenario 2: Global = Exam, Folder A = Practice with manual `true` at Folder A, toggle Practice->Exam->Practice
	const s2: SimState = {
		globalLang: true,
		wsLang: undefined,
		folderALang: true,
		globalBackup: undefined,
		wsBackup: undefined,
		folderABackup: undefined,
		globalMode: 'exam',
		wsMode: undefined,
		folderAMode: 'practice',
	};
	syncAll(s2);
	assert.equal(effectiveA(s2), true);
	assert.equal(effectiveB(s2), false);
	s2.folderAMode = 'exam';
	syncAll(s2);
	assert.equal(effectiveA(s2), false);
	s2.folderAMode = 'practice';
	syncAll(s2);
	assert.equal(effectiveA(s2), true, 'Manual true at Folder A must recover after Exam -> Practice under Global Exam');
	assert.equal(s2.folderALang, true);
	assert.equal(s2.folderABackup, undefined);

	// Scenario 3: Manual `false` at Folder A stays `false` across Practice -> Exam -> Practice
	const s3: SimState = {
		globalLang: true,
		wsLang: undefined,
		folderALang: false,
		globalBackup: undefined,
		wsBackup: undefined,
		folderABackup: undefined,
		globalMode: undefined,
		wsMode: 'exam',
		folderAMode: 'practice',
	};
	syncAll(s3);
	assert.equal(effectiveA(s3), false);
	s3.folderAMode = 'exam';
	syncAll(s3);
	assert.equal(effectiveA(s3), false);
	s3.folderAMode = 'practice';
	syncAll(s3);
	assert.equal(effectiveA(s3), false, 'Manual false at Folder A must stay false');

	// Scenario 4: Both Practice, user manually set Workspace inlineSuggest = false -> Folder A stays false
	const s4: SimState = {
		globalLang: true,
		wsLang: false,
		folderALang: undefined,
		globalBackup: undefined,
		wsBackup: undefined,
		folderABackup: undefined,
		globalMode: undefined,
		wsMode: 'practice',
		folderAMode: 'practice',
	};
	syncAll(s4);
	assert.equal(effectiveA(s4), false, 'User-disabled Workspace inlineSuggest must NOT be overridden when parent is Practice');
	assert.equal(s4.folderALang, undefined);

	// Scenario 5: Global backup restores true, false, and undefined across workspaces
	for (const orig of [true, false, undefined] as const) {
		const sg: SimState = {
			globalLang: orig,
			wsLang: undefined,
			folderALang: undefined,
			globalBackup: undefined,
			wsBackup: undefined,
			folderABackup: undefined,
			globalMode: 'exam',
			wsMode: undefined,
			folderAMode: undefined,
		};
		syncAll(sg);
		assert.equal(sg.globalLang, false);
		// Simulate closing Workspace A & opening Workspace B (workspaceState wiped, globalState preserved)
		sg.wsBackup = undefined;
		sg.folderABackup = undefined;
		sg.globalMode = 'practice';
		syncAll(sg);
		assert.equal(sg.globalLang, orig, `Global inlineSuggest must restore exact original value: ${String(orig)}`);
		assert.equal(sg.globalBackup, undefined);
	}
});

runTest('audit 39b99c6 fix: inherited Exam suppresses child manual inlineSuggest=true and restores on Practice', () => {
	interface MultiRootSim {
		globalMode: 'practice' | 'exam' | undefined;
		wsMode: 'practice' | 'exam' | undefined;
		folderAMode: 'practice' | 'exam' | undefined;
		folderBMode: 'practice' | 'exam' | undefined;
		globalLang: boolean | undefined;
		wsLang: boolean | undefined;
		wsNonLang: boolean | undefined;
		folderALang: boolean | undefined;
		folderANonLang: boolean | undefined;
		folderBLang: boolean | undefined;
		folderBNonLang: boolean | undefined;
		globalBackup: InlineSuggestBackup | undefined;
		wsBackup: InlineSuggestBackup | undefined;
		folderABackup: InlineSuggestBackup | undefined;
		folderBBackup: InlineSuggestBackup | undefined;
	}

	const effectiveA = (s: MultiRootSim): boolean =>
		s.folderALang ?? s.folderANonLang ?? s.wsLang ?? s.wsNonLang ?? s.globalLang ?? true;
	const effectiveB = (s: MultiRootSim): boolean =>
		s.folderBLang ?? s.folderBNonLang ?? s.wsLang ?? s.wsNonLang ?? s.globalLang ?? true;

	const syncMultiRoot = (s: MultiRootSim): void => {
		const globalEffective: 'practice' | 'exam' = s.globalMode === 'exam' ? 'exam' : 'practice';
		if (globalEffective === 'exam') {
			const p = planInlineSuggestSync({
				mode: 'exam',
				target: 'global',
				currentAtTarget: s.globalLang,
				backup: s.globalBackup,
				parentIsExam: false,
				parentNonExamEffective: true,
			});
			if (p.writeBackup) {
				s.globalBackup = p.nextBackup;
			}
			if (p.writeConfig) {
				s.globalLang = p.nextConfigValue;
			}
		} else if (s.globalBackup !== undefined) {
			const orig = s.globalBackup.value;
			s.globalBackup = undefined;
			s.globalLang = orig;
		}

		const wsDecision = decideChildScopeAction({
			explicitStudyMode: s.wsMode,
			inheritedMode: globalEffective,
			langValue: s.wsLang,
			nonLangValue: s.wsNonLang,
			hasBackup: s.wsBackup !== undefined,
		});
		if (wsDecision.action === 'sync' && wsDecision.mode) {
			const p = planInlineSuggestSync({
				mode: wsDecision.mode,
				target: 'workspace',
				currentAtTarget: s.wsLang,
				scopeNonLangValue: s.wsNonLang,
				backup: s.wsBackup,
				parentIsExam: globalEffective === 'exam',
				parentNonExamEffective: resolveParentNonExamEffective({
					globalBackup: s.globalBackup,
					globalLanguageValue: s.globalLang,
					defaultValue: true,
				}),
			});
			if (p.writeBackup) {
				s.wsBackup = p.nextBackup;
			}
			if (p.writeConfig) {
				s.wsLang = p.nextConfigValue;
			}
		} else if (wsDecision.action === 'restore' && s.wsBackup !== undefined) {
			const orig = s.wsBackup.value;
			s.wsBackup = undefined;
			s.wsLang = orig;
		}

		const wsEffective: 'practice' | 'exam' =
			s.wsMode !== undefined ? s.wsMode : globalEffective;

		const syncFolder = (which: 'A' | 'B'): void => {
			const modeKey = which === 'A' ? 'folderAMode' : 'folderBMode';
			const langKey = which === 'A' ? 'folderALang' : 'folderBLang';
			const nonLangKey = which === 'A' ? 'folderANonLang' : 'folderBNonLang';
			const backupKey = which === 'A' ? 'folderABackup' : 'folderBBackup';
			const d = decideChildScopeAction({
				explicitStudyMode: s[modeKey],
				inheritedMode: wsEffective,
				langValue: s[langKey],
				nonLangValue: s[nonLangKey],
				hasBackup: s[backupKey] !== undefined,
			});
			if (d.action === 'sync' && d.mode) {
				const p = planInlineSuggestSync({
					mode: d.mode,
					target: 'workspaceFolder',
					currentAtTarget: s[langKey],
					scopeNonLangValue: s[nonLangKey],
					backup: s[backupKey],
					parentIsExam: wsEffective === 'exam',
					parentNonExamEffective: resolveParentNonExamEffective({
						wsBackup: s.wsBackup,
						wsLanguageValue: s.wsLang,
						wsValue: s.wsNonLang,
						globalBackup: s.globalBackup,
						globalLanguageValue: s.globalLang,
						defaultValue: true,
					}),
				});
				if (p.writeBackup) {
					s[backupKey] = p.nextBackup;
				}
				if (p.writeConfig) {
					s[langKey] = p.nextConfigValue;
				}
			} else if (d.action === 'restore' && s[backupKey] !== undefined) {
				const orig = s[backupKey]!.value;
				s[backupKey] = undefined;
				s[langKey] = orig;
			}
		};

		syncFolder('A');
		syncFolder('B');
	};

	const baseSim = (): MultiRootSim => ({
		globalMode: undefined,
		wsMode: undefined,
		folderAMode: undefined,
		folderBMode: undefined,
		globalLang: true,
		wsLang: undefined,
		wsNonLang: undefined,
		folderALang: undefined,
		folderANonLang: undefined,
		folderBLang: undefined,
		folderBNonLang: undefined,
		globalBackup: undefined,
		wsBackup: undefined,
		folderABackup: undefined,
		folderBBackup: undefined,
	});

	// 1. Workspace = Exam, Folder A = Practice, Folder B has NO studyMode + manual [telu-pseudo] inlineSuggest = true
	const wsExam = baseSim();
	wsExam.wsMode = 'exam';
	wsExam.folderAMode = 'practice';
	wsExam.folderBLang = true;
	syncMultiRoot(wsExam);
	assert.equal(effectiveA(wsExam), true, 'Folder A Practice stays true');
	assert.equal(effectiveB(wsExam), false, 'Folder B inheriting Workspace Exam must be suppressed to false');
	assert.deepEqual(wsExam.folderBBackup, { value: true }, 'Folder B manual true must be backed up');
	for (let i = 0; i < 4; i++) {
		syncMultiRoot(wsExam);
		assert.equal(effectiveB(wsExam), false);
		assert.deepEqual(wsExam.folderBBackup, { value: true });
	}
	wsExam.wsMode = 'practice';
	syncMultiRoot(wsExam);
	assert.equal(effectiveB(wsExam), true, 'Folder B must restore manual true when Workspace returns to Practice');
	assert.equal(wsExam.folderBLang, true, 'Folder B language setting must be restored to explicit true');
	assert.equal(wsExam.folderBBackup, undefined, 'Folder B backup must be cleared after restore');
	// Second cycle Practice -> Exam -> Practice
	wsExam.wsMode = 'exam';
	syncMultiRoot(wsExam);
	assert.equal(effectiveB(wsExam), false, 'Second cycle Workspace Exam must suppress Folder B again');
	wsExam.wsMode = 'practice';
	syncMultiRoot(wsExam);
	assert.equal(effectiveB(wsExam), true, 'Second cycle Workspace Practice must restore Folder B true again');

	// 2. Global = Exam, Workspace unset, Folder B has NO studyMode + manual [telu-pseudo] inlineSuggest = true
	const globalExam = baseSim();
	globalExam.globalMode = 'exam';
	globalExam.folderBLang = true;
	syncMultiRoot(globalExam);
	assert.equal(effectiveB(globalExam), false, 'Folder B inheriting Global Exam must be suppressed to false');
	assert.equal(globalExam.wsLang, undefined, 'Clean Workspace settings must not be polluted');
	assert.equal(globalExam.wsBackup, undefined, 'Clean Workspace must have no backup');
	assert.deepEqual(globalExam.folderBBackup, { value: true });
	globalExam.globalMode = 'practice';
	syncMultiRoot(globalExam);
	assert.equal(effectiveB(globalExam), true, 'Folder B must restore manual true when Global returns to Practice');
	assert.equal(globalExam.folderBLang, true);
	assert.equal(globalExam.folderBBackup, undefined);

	// 3. Workspace = Exam, Folder B has NO studyMode + non-language editor.inlineSuggest.enabled = true
	const nonLang = baseSim();
	nonLang.wsMode = 'exam';
	nonLang.folderBNonLang = true;
	syncMultiRoot(nonLang);
	assert.equal(effectiveB(nonLang), false, 'Non-language Folder B true must be suppressed during inherited Exam');
	assert.deepEqual(nonLang.folderBBackup, { value: undefined });
	nonLang.wsMode = 'practice';
	syncMultiRoot(nonLang);
	assert.equal(nonLang.folderBLang, undefined, 'Temporary language override must be removed on Practice');
	assert.equal(effectiveB(nonLang), true, 'Effective Folder B returns to true via non-language setting');
	assert.equal(nonLang.folderBBackup, undefined);

	// 4. Clean Folder B (no inlineSuggest) and manual-false Folder B stay untouched (noop) under inherited Exam
	assert.deepEqual(
		decideChildScopeAction({
			explicitStudyMode: undefined,
			inheritedMode: 'exam',
			langValue: undefined,
			nonLangValue: undefined,
			hasBackup: false,
		}),
		{ action: 'noop' }
	);
	assert.deepEqual(
		decideChildScopeAction({
			explicitStudyMode: undefined,
			inheritedMode: 'exam',
			langValue: false,
			nonLangValue: true,
			hasBackup: false,
		}),
		{ action: 'noop' }
	);

	// 5. Global = Exam, Workspace has NO studyMode + manual [telu-pseudo] inlineSuggest = true, Folder A = Practice, Folder B clean
	const wsManualTrue = baseSim();
	wsManualTrue.globalMode = 'exam';
	wsManualTrue.wsLang = true;
	wsManualTrue.folderAMode = 'practice';
	syncMultiRoot(wsManualTrue);
	assert.equal(effectiveB(wsManualTrue), false, 'Workspace inheriting Global Exam must suppress its manual true');
	assert.equal(effectiveA(wsManualTrue), true, 'Folder A explicit Practice still recovers true');
	assert.deepEqual(wsManualTrue.wsBackup, { value: true });
	assert.equal(wsManualTrue.folderBLang, undefined, 'Clean Folder B stays untouched');
	wsManualTrue.globalMode = 'practice';
	syncMultiRoot(wsManualTrue);
	assert.equal(wsManualTrue.wsLang, true, 'Workspace manual true must be restored when Global returns to Practice');
	assert.equal(wsManualTrue.wsBackup, undefined);
	assert.equal(wsManualTrue.folderALang, undefined);

	// 6. Cross-workspace: Folder B suppressed via multi-root Exam, then opened standalone (workspaceState wiped, folder backup preserved in globalState)
	const crossGlobalStore = new Map<string, InlineSuggestBackup>();
	const folderBKey = 'inlineSuggestBackup:folder:/tmp/folderb';
	// Multi-root Exam suppresses Folder B manual true -> persists backup under global folder key
	let folderBDiskLang: boolean | undefined = true;
	const multiPlan = planInlineSuggestSync({
		mode: 'exam',
		target: 'workspaceFolder',
		currentAtTarget: folderBDiskLang,
		backup: crossGlobalStore.get(folderBKey),
		parentIsExam: true,
		parentNonExamEffective: true,
	});
	if (multiPlan.writeBackup && multiPlan.nextBackup) {
		crossGlobalStore.set(folderBKey, multiPlan.nextBackup);
	}
	if (multiPlan.writeConfig) {
		folderBDiskLang = multiPlan.nextConfigValue;
	}
	assert.equal(folderBDiskLang, false);
	assert.deepEqual(crossGlobalStore.get(folderBKey), { value: true });

	// Standalone Folder B opens in Practice (no workspace Exam) -> looks up same global folder key and restores true
	const standaloneDecision = decideChildScopeAction({
		explicitStudyMode: undefined,
		inheritedMode: 'practice',
		langValue: folderBDiskLang,
		nonLangValue: undefined,
		hasBackup: crossGlobalStore.has(folderBKey),
	});
	assert.deepEqual(standaloneDecision, { action: 'restore' });
	const restoredVal = crossGlobalStore.get(folderBKey)!.value;
	folderBDiskLang = restoredVal;
	crossGlobalStore.delete(folderBKey);
	assert.equal(folderBDiskLang, true, 'Standalone Folder B must restore manual true from global folder backup');
	assert.equal(crossGlobalStore.has(folderBKey), false);
});

runTest('audit 79bdee6 fix 1: exponentiation ^ converts to math.Pow (int & real) with right-associativity and builds/runs in Go', () => {
	const src = [
		'procedure kuadrat(in/out v : integer)',
		'algoritma',
		'    v <- v ^ 2',
		'endprocedure',
		'',
		'function pangkatTiga(n : integer) -> integer',
		'algoritma',
		'    return n ^ 3',
		'endfunction',
		'',
		'program UjiPangkat',
		'kamus',
		'    x, y, i, math : integer',
		'    a, b, r1, r2, r3, r4, r5 : real',
		'    T : array [1..10] of integer',
		'algoritma',
		'    x <- 2 ^ 3',
		'    y <- 2 ^ 3 ^ 2',
		'    math <- (1 + 2) ^ 2',
		'    a <- 2.5',
		'    b <- 3.0',
		'    r1 <- a ^ b',
		'    r2 <- 2 ^ -3',
		'    r3 <- -2 ^ 2',
		'    r4 <- (-2) ^ 2',
		'    r5 <- x ^ 2',
		'    T[2 ^ 2 + 1] <- 42',
		'    kuadrat(math)',
		'    for i <- 1 to 2 ^ 2 do',
		'        T[i] <- i',
		'    endfor',
		'    output(x, y, math, pangkatTiga(3), r1, r2, r3, r4, r5, T[2 ^ 2], T[5])',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Valid ^ program must have 0 strict lint issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('"math"'), 'Generated Go must import "math"');
	assert.ok(goCode.includes('"fmt"'), 'Generated Go must import "fmt"');
	assert.ok(goCode.includes('math.Pow('), 'Generated Go must use math.Pow');
	assert.ok(!goCode.includes('2 ^ 3'), 'Generated Go must not emit Go XOR ^ for exponentiation');
	assert.ok(goCode.includes('var x, y, i, math_ int'), 'User variable named math must be sanitized when math package is imported');
	verifyGoProgram('audit-79bdee6-pow', goCode, '8 512 81 27 15.625 0.125 -4 4 64 4 42');

	// Math-only program without fmt must only import "math" (no unused "fmt")
	const mathOnly = [
		'function f(x : real) -> real',
		'algoritma',
		'    return x ^ 2',
		'endfunction',
		'program OnlyMath',
		'kamus',
		'    r : real',
		'algoritma',
		'    r <- f(3.0)',
		'    if r == 9.0 then',
		'        r <- r ^ 0.5',
		'    endif',
		'endprogram',
	].join('\n');
	const mathOnlyGo = convertPseudocodeToGo(mathOnly);
	assert.ok(mathOnlyGo.includes('import "math"'), 'Math-only Go must emit import "math"');
	assert.ok(!mathOnlyGo.includes('"fmt"'), 'Math-only Go must not emit unused fmt import');
	verifyGoProgram('audit-79bdee6-pow-math-only', mathOnlyGo);
});

runTest('audit 79bdee6 fix 2: not precedence wraps comparisons as !(x == y) per Spec 4.4 and compiles in Go', () => {
	const src = [
		'function beda(a, b : integer) -> boolean',
		'algoritma',
		'    return not a == b',
		'endfunction',
		'',
		'program UjiNotPrecedence',
		'kamus',
		'    x, y, z : integer',
		'    ok, found : boolean',
		'algoritma',
		'    x <- 3',
		'    y <- 5',
		'    z <- 1',
		'    found <- false',
		'    ok <- not x == y',
		'    if not x == y then',
		'        output("A")',
		'    else if not x != y then',
		'        output("B")',
		'    endif',
		'    if not x == y and z > 0 then',
		'        output("C")',
		'    endif',
		'    if not (x == y) and not(x > y) and not found then',
		'        output("D")',
		'    endif',
		'    if not x + 2 == y then',
		'        output("E")',
		'    endif',
		'    if not 2 ^ 3 == 9 then',
		'        output("F")',
		'    endif',
		'    while not x == y do',
		'        x <- x + 1',
		'    endwhile',
		'    repeat',
		'        z <- z + 1',
		'    until not z < 3',
		'    output(ok, beda(1, 2), x, z)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Valid not-comparison program must have 0 strict lint issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('if !(x == y) {'), `Expected 'if !(x == y) {' in Go:\n${goCode}`);
	assert.ok(goCode.includes('} else if !(x != y) {'), `Expected '} else if !(x != y) {' in Go:\n${goCode}`);
	assert.ok(goCode.includes('if !(x == y) && z > 0 {'), `Expected 'if !(x == y) && z > 0 {' in Go:\n${goCode}`);
	assert.ok(goCode.includes('if !(x == y) && !(x > y) && !found {'), `Expected clean parens and !found in Go:\n${goCode}`);
	assert.ok(goCode.includes('for !(x == y) {'), `Expected 'for !(x == y) {' in Go:\n${goCode}`);
	assert.ok(goCode.includes('if !(z < 3) {'), `Expected 'if !(z < 3) {' in Go:\n${goCode}`);
	assert.ok(goCode.includes('return !(a == b)'), `Expected 'return !(a == b)' in Go:\n${goCode}`);
	assert.ok(!goCode.includes('!x == y'), 'Must never emit invalid !x == y');
	verifyGoProgram(
		'audit-79bdee6-not-precedence',
		goCode,
		['A', 'C', 'D', 'F', 'true true 5 3'].join('\n')
	);
});

runTest('audit 79bdee6 fix 3: assignment operator <- / ← / := inside conditions or expressions is flagged in strict & relaxed', () => {
	const invalidCases: { name: string; body: string }[] = [
		{ name: 'if <-', body: 'if x <- 1 then\n    output(x)\nendif' },
		{ name: 'if ←', body: 'if x ← 1 then\n    output(x)\nendif' },
		{ name: 'if :=', body: 'if x := 1 then\n    output(x)\nendif' },
		{ name: 'else if <-', body: 'if x == 0 then\n    output(x)\nelse if x <- 1 then\n    output(x)\nendif' },
		{ name: 'elseif <-', body: 'if x == 0 then\n    output(x)\nelseif x <- 1 then\n    output(x)\nendif' },
		{ name: 'while <-', body: 'while x <- 1 do\n    output(x)\nendwhile' },
		{ name: 'until <-', body: 'repeat\n    output(x)\nuntil x <- 1' },
		{ name: 'output <-', body: 'output(x <- 1)' },
		{ name: 'chained <-', body: 'y <- x <- 1' },
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const tc of invalidCases) {
			const doc = [
				'program UjiAssignInCond',
				'kamus',
				'    x, y : integer',
				'algoritma',
				'    x <- 0',
				'    y <- 0',
				...tc.body.split('\n').map((l) => `    ${l}`),
				'endprogram',
			].join('\n');
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'assignment-in-expression' && iss.severity === 'error'),
				`[${mode}] ${tc.name} must flag assignment-in-expression error, got: ${JSON.stringify(issues)}`
			);
		}
	}

	// Valid negative comparisons (with space `< -1`, `<= -1`, `< (-1)`) and string literal `"<-"` must remain 0 issues
	const validDoc = [
		'program UjiValidNegCmp',
		'kamus',
		'    x : integer',
		'    s : string',
		'algoritma',
		'    x <- 0',
		'    s <- "<-"',
		'    if x < -1 or x <= -5 or x < (-1) or s == "<-" then',
		'        output(x)',
		'    endif',
		'endprogram',
	].join('\n');
	for (const mode of ['strict', 'relaxed'] as const) {
		assert.deepEqual(analyzeTeluDocument(validDoc, mode), [], `[${mode}] valid < -1 and "<-" must pass`);
	}
});

runTest('audit 79bdee6 fix 4: function missing -> return type is flagged in strict & relaxed and Go converter keeps body scoped', () => {
	const invalidFunctions: { name: string; src: string }[] = [
		{
			name: 'missing -> type',
			src: [
				'function f(a : integer)',
				'algoritma',
				'    return a + 1',
				'endfunction',
			].join('\n'),
		},
		{
			name: 'empty after ->',
			src: [
				'function f(a : integer) ->',
				'algoritma',
				'    return a + 1',
				'endfunction',
			].join('\n'),
		},
		{
			name: 'colon instead of ->',
			src: [
				'function f(a : integer) : integer',
				'algoritma',
				'    return a + 1',
				'endfunction',
			].join('\n'),
		},
		{
			name: 'zero-param missing ->',
			src: [
				'function f()',
				'algoritma',
				'    return 1',
				'endfunction',
			].join('\n'),
		},
		{
			name: 'multiline header missing ->',
			src: [
				'function f(',
				'    a : integer,',
				'    b : integer',
				')',
				'algoritma',
				'    return a + b',
				'endfunction',
			].join('\n'),
		},
		{
			name: 'forward function in kamus missing ->',
			src: [
				'program P',
				'kamus',
				'    function f(a : integer)',
				'    x : integer',
				'algoritma',
				'    x <- 1',
				'endprogram',
			].join('\n'),
		},
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const tc of invalidFunctions) {
			const issues = analyzeTeluDocument(tc.src, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'missing-return-type' && iss.severity === 'error'),
				`[${mode}] ${tc.name} must flag missing-return-type error, got: ${JSON.stringify(issues)}`
			);
		}
	}

	// Valid functions (ASCII ->, Unicode →, custom type, array return, multiline header) must pass with 0 issues
	const validFuncs = [
		'type tabInt : array [1..5] of integer',
		'',
		'function f1(a : integer) -> integer',
		'algoritma',
		'    return a',
		'endfunction',
		'',
		'function f2(a : real) → real',
		'algoritma',
		'    return a',
		'endfunction',
		'',
		'function f3(',
		'    a : integer,',
		'    b : integer',
		') -> tabInt',
		'kamus',
		'    T : tabInt',
		'algoritma',
		'    T[1] <- a + b',
		'    return T',
		'endfunction',
		'',
		'program UjiValidFuncs',
		'kamus',
		'    function f1(a : integer) -> integer',
		'    x : integer',
		'algoritma',
		'    x <- f1(1)',
		'    output(x)',
		'endprogram',
	].join('\n');
	for (const mode of ['strict', 'relaxed'] as const) {
		assert.deepEqual(analyzeTeluDocument(validFuncs, mode), [], `[${mode}] valid functions must have 0 issues`);
	}

	// Go converter must not spill body of malformed `function f(a : integer)` to top-level
	const malformedGo = convertPseudocodeToGo(
		[
			'function f(a : integer)',
			'kamus',
			'    x : integer',
			'algoritma',
			'    x <- a + 1',
			'    return x',
			'endfunction',
		].join('\n')
	);
	assert.ok(
		malformedGo.includes('func f(a int) /* TODO: tambahkan tipe kembalian (-> tipe) */ {'),
		`Expected scoped func fallback header in Go:\n${malformedGo}`
	);
	assert.ok(malformedGo.includes('\tvar x int'), 'Local kamus must remain indented inside func body');
	assert.ok(malformedGo.includes('\tx = a + 1'), 'Local statements must remain indented inside func body');
	assert.ok(malformedGo.includes('\treturn x'), 'Return statement must remain indented inside func body');
});

runTest('audit 36f120e fix 1 (O2-24): ^ in input(...) and out/in/out pointer argument indices builds & runs in Go', () => {
	const src = [
		'type barang <',
		'    harga : integer',
		'>',
		'',
		'procedure tambahSatu(in/out v : integer)',
		'algoritma',
		'    v <- v + 1',
		'endprocedure',
		'',
		'program UjiInputPtrPow',
		'kamus',
		'    T : array [1..8] of integer',
		'    M : array [1..4, 1..4] of integer',
		'    B : array [1..8] of barang',
		'algoritma',
		'    input(T[2 ^ 3])',
		'    tambahSatu(T[2 ^ 3])',
		'    input(M[2 ^ 2, 2 ^ 1])',
		'    input(B[2 ^ 3].harga)',
		'    output(T[8], T[1], M[4, 2], B[8].harga)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Valid input/pointer ^ index program must have 0 strict issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('fmt.Scan(&T[int(math.Pow(float64(2), float64(3)))])'), `Expected math.Pow in fmt.Scan:\n${goCode}`);
	assert.ok(goCode.includes('tambahSatu(&T[int(math.Pow(float64(2), float64(3)))])'), `Expected math.Pow in pointer arg:\n${goCode}`);
	assert.ok(!goCode.includes('2 ^ 3'), 'Must not leave Go XOR ^ in input/pointer indices');
	verifyGoProgram('audit-36f120e-o2-24', goCode, '100 0 55 777', '99 55 777\n');
});

runTest('audit 36f120e fix 2 (O2-25): constant integer power folds to Go const usable as array size without unused math import', () => {
	const src = [
		'constant BASE : integer = 2',
		'constant N : integer = BASE ^ 3',
		'constant K : integer = 2 ^ 3',
		'constant R : real = 2 ^ -3',
		'type tabN : array [1..N] of integer',
		'',
		'program UjiConstPowArray',
		'kamus',
		'    A : tabN',
		'    B : array [1..K] of integer',
		'    C : array [0..N-1] of integer',
		'    D : array [1..2 ^ 2] of integer',
		'algoritma',
		'    A[8] <- 88',
		'    B[8] <- 77',
		'    C[7] <- 66',
		'    D[4] <- 44',
		'    output(N, K, R, A[8], B[8], C[7], D[4])',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Valid constant ^ array size program must have 0 strict issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('const N int = 8'), `Expected folded const N int = 8:\n${goCode}`);
	assert.ok(goCode.includes('const K int = 8'), `Expected folded const K int = 8:\n${goCode}`);
	assert.ok(goCode.includes('const R float64 = 0.125'), `Expected folded const R float64 = 0.125:\n${goCode}`);
	assert.ok(!goCode.includes('var N int'), 'Constant integer power must stay const, not var');
	assert.ok(!goCode.includes('"math"'), 'Fully folded constant powers must not emit unused "math" import');
	verifyGoProgram('audit-36f120e-o2-25', goCode, '8 8 0.125 88 77 66 44');
});

runTest('audit 36f120e fix 3 (O2-12): math + math_ and range + range_ + range__ avoid duplicate Go declarations', () => {
	const src = [
		'procedure tambah(in/out math : integer, in math_ : integer)',
		'algoritma',
		'    math <- math + math_',
		'endprocedure',
		'',
		'program UjiCollision',
		'kamus',
		'    math, math_ : integer',
		'    range, range_, range__ : integer',
		'algoritma',
		'    math <- 2 ^ 3',
		'    math_ <- 10',
		'    tambah(math, math_)',
		'    range <- 1',
		'    range_ <- 2',
		'    range__ <- 3',
		'    output(math, math_, range, range_, range__)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Reserved + underscore identifier program must have 0 strict issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('var math__, math_ int'), `Expected collision-free math__, math_:\n${goCode}`);
	assert.ok(goCode.includes('var range___, range_, range__ int'), `Expected collision-free range___:\n${goCode}`);
	assert.ok(goCode.includes('math.Pow('), 'Imported math.Pow must remain intact');
	verifyGoProgram('audit-36f120e-o2-12', goCode, '18 10 1 2 3');
});

runTest('audit 36f120e notes: malformed function parens do not emit missing-return-type & string literal __TELU_MATH_POW__ stays intact', () => {
	const malformedParenHeaders = [
		'function f(a : integer -> integer',
		'function f(a : integer)) -> integer',
		'function f((a : integer)) -> integer',
		'function f a : integer) -> integer',
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const header of malformedParenHeaders) {
			const doc = [header, 'algoritma', '    return a', 'endfunction'].join('\n');
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'invalid-function-header'),
				`[${mode}] '${header}' must flag invalid-function-header, got: ${JSON.stringify(issues)}`
			);
			assert.ok(
				!issues.some((iss) => iss.code === 'missing-return-type'),
				`[${mode}] '${header}' has -> integer so must NOT flag missing-return-type, got: ${JSON.stringify(issues)}`
			);
		}
	}

	const sentinelLiteralSrc = [
		'program UjiSentinelLiteral',
		'kamus',
		'    s : string',
		'    x : integer',
		'algoritma',
		'    s <- "__TELU_MATH_POW__(2, 3)"',
		'    x <- 2 ^ 3',
		'    output(s, x)',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(sentinelLiteralSrc, 'strict'), []);
	const goCode = convertPseudocodeToGo(sentinelLiteralSrc);
	assert.ok(
		goCode.includes('"__TELU_MATH_POW__(2, 3)"'),
		`String literal containing sentinel must not be altered:\n${goCode}`
	);
	verifyGoProgram('audit-36f120e-sentinel-literal', goCode, '__TELU_MATH_POW__(2, 3) 8');
});

runTest('audit 526db51 fix 1 (O2-29): local constant scope does not leak between functions', () => {
	const src = [
		'program Cek',
		'kamus',
		'algoritma',
		'    output(A(), B())',
		'endprogram',
		'',
		'function A() -> integer',
		'kamus',
		'    constant BASE : integer = 3',
		'algoritma',
		'    return BASE',
		'endfunction',
		'',
		'function B() -> real',
		'kamus',
		'    constant BASE : real = 1.5',
		'    constant S : real = BASE ^ 2',
		'algoritma',
		'    return S',
		'endfunction',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), [], 'Valid scoped-constant program must have 0 strict issues');
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('const S float64 = 2.25'), `Expected local real BASE ^ 2 = 2.25:\n${goCode}`);
	verifyGoProgram('audit-526db51-o2-29', goCode, '3 2.25');

	// Also verify local constant shadows a global constant of the same name
	const shadowSrc = [
		'constant BASE : integer = 10',
		'program CekShadow',
		'kamus',
		'algoritma',
		'    output(BASE, C())',
		'endprogram',
		'',
		'function C() -> real',
		'kamus',
		'    constant BASE : real = 1.5',
		'    constant S : real = BASE ^ 2',
		'algoritma',
		'    return S',
		'endfunction',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(shadowSrc, 'strict'), []);
	verifyGoProgram('audit-526db51-o2-29-shadow', convertPseudocodeToGo(shadowSrc), '10 2.25');
});

runTest('audit 526db51 fix 2 (O2-26): multiline malformed function headers with -> integer do not emit missing-return-type', () => {
	const malformedMultilineHeaders = [
		'function jumlah(x : integer,\n    y : integer -> integer',
		'function jumlah(x : integer,\n    y : integer)) -> integer',
		'function jumlah((x : integer,\n    y : integer) -> integer',
		'function jumlah x : integer,\n    y : integer) -> integer',
		'function jumlah(\n    x : integer,\n    y : integer -> integer',
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const header of malformedMultilineHeaders) {
			const doc = [header, 'algoritma', '    return x + y', 'endfunction'].join('\n');
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'invalid-function-header'),
				`[${mode}] multiline '${header}' must flag invalid-function-header, got: ${JSON.stringify(issues)}`
			);
			assert.ok(
				!issues.some((iss) => iss.code === 'missing-return-type'),
				`[${mode}] multiline '${header}' has -> integer so must NOT flag missing-return-type, got: ${JSON.stringify(issues)}`
			);
		}
	}

	// Valid multiline header where `-> integer` is on the line after `)` must pass with 0 issues
	const validNextLineArrow = [
		'function jumlah(',
		'    x : integer,',
		'    y : integer',
		')',
		'-> integer',
		'algoritma',
		'    return x + y',
		'endfunction',
	].join('\n');
	for (const mode of ['strict', 'relaxed'] as const) {
		assert.deepEqual(analyzeTeluDocument(validNextLineArrow, mode), []);
	}
});

runTest('audit 526db51 fix 3 (O2-30): array [0..N] allocates [N + 1] slots so T[N] compiles and runs in Go', () => {
	const src = [
		'constant N : integer = 5',
		'type tabZero : array [0..N] of integer',
		'',
		'program UjiZeroToN',
		'kamus',
		'    T : tabZero',
		'    U : array [0..N] of integer',
		'    V : array [0..N-1] of integer',
		'algoritma',
		'    T[0] <- 10',
		'    T[N] <- 50',
		'    U[N] <- 60',
		'    V[N - 1] <- 40',
		'    output(T[0], T[N], U[N], V[N - 1])',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('type tabZero [N + 1]int'), `Expected [N + 1]int for 0..N:\n${goCode}`);
	assert.ok(goCode.includes('var U [N + 1]int'), `Expected var U [N + 1]int for 0..N:\n${goCode}`);
	assert.ok(goCode.includes('var V [N]int'), `Expected var V [N]int preserved for 0..N-1:\n${goCode}`);
	verifyGoProgram('audit-526db51-o2-30', goCode, '10 50 60 40');
});

runTest('audit 526db51 fix 4 (O2-31): chained real constants R = 1.5, S = R ^ 2, Z = S + 1 all remain Go const', () => {
	const src = [
		'constant R : real = 1.5',
		'constant S : real = R ^ 2',
		'constant Z : real = S + 1',
		'',
		'program UjiChainedRealConst',
		'kamus',
		'algoritma',
		'    output(R, S, Z)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('const R float64 = 1.5'), `Expected const R:\n${goCode}`);
	assert.ok(goCode.includes('const S float64 = 2.25'), `Expected folded const S:\n${goCode}`);
	assert.ok(goCode.includes('const Z float64 = S + 1'), `Expected const Z:\n${goCode}`);
	assert.ok(!goCode.includes('var S float64'), 'S must stay const, not var');
	assert.ok(!goCode.includes('"math"'), 'Folded real constants must not emit unused "math" import');
	verifyGoProgram('audit-526db51-o2-31', goCode, '1.5 2.25 3.25');
});

runTest('audit 526db51 fix 5 (O2-32): power assignment/return/param on named type alias (Bilangan : integer, Desimal : real) builds & runs in Go', () => {
	const src = [
		'type Bilangan : integer',
		'type Desimal : real',
		'',
		'function pangkatBil(n : Bilangan) -> Bilangan',
		'algoritma',
		'    return n ^ 3',
		'endfunction',
		'',
		'procedure cetakBil(in b : Bilangan)',
		'algoritma',
		'    output(b)',
		'endprocedure',
		'',
		'program UjiTypeAliasPow',
		'kamus',
		'    x, y : Bilangan',
		'    a, b : Desimal',
		'    T : array [1..5] of Bilangan',
		'algoritma',
		'    x <- 2 ^ 3',
		'    y <- x + 2 ^ 2',
		'    T[1] <- 3 ^ 2',
		'    a <- 2.5 ^ 2',
		'    b <- a ^ 2',
		'    cetakBil(2 ^ 4)',
		'    output(x, y, T[1], pangkatBil(2), a, b)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('x = Bilangan(math.Pow(float64(2), float64(3)))'), `Expected Bilangan cast on pow:\n${goCode}`);
	assert.ok(goCode.includes('a = Desimal(math.Pow(2.5, float64(2)))'), `Expected Desimal cast on pow:\n${goCode}`);
	verifyGoProgram('audit-526db51-o2-32', goCode, '16\n8 12 9 8 6.25 39.0625');
});

runTest('audit 526db51 fix 6 (O2-12): functions/procedures named main and init are sanitized cleanly and compile/run in Go', () => {
	const src = [
		'function main(x : integer) -> integer',
		'algoritma',
		'    return x + 1',
		'endfunction',
		'',
		'function init(x : integer) -> integer',
		'algoritma',
		'    return x * 2',
		'endfunction',
		'',
		'function main_(x : integer) -> integer',
		'algoritma',
		'    return x + 10',
		'endfunction',
		'',
		'program UjiMainInit',
		'kamus',
		'    a, b, c : integer',
		'algoritma',
		'    a <- main(5)',
		'    b <- init(3)',
		'    c <- main_(5)',
		'    output(a, b, c)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('func main__(x int) int {'), `Expected collision-free func main__:\n${goCode}`);
	assert.ok(goCode.includes('func init_(x int) int {'), `Expected sanitized func init_:\n${goCode}`);
	assert.ok(goCode.includes('func main_(x int) int {'), `Expected user func main_ preserved:\n${goCode}`);
	assert.ok(goCode.includes('func main() {'), 'Program entrypoint func main() must remain intact');
	verifyGoProgram('audit-526db51-o2-12-main-init', goCode, '6 6 15');
});

runTest('audit 08d7daf fix 1 (O2-29): global constant scope is restored after endfunction/endprocedure', () => {
	const src = [
		'constant BASE : real = 2',
		'function A() -> real',
		'kamus',
		'    constant BASE : real = 3',
		'algoritma',
		'    return BASE',
		'endfunction',
		'constant S : real = BASE ^ 2',
		'program Uji',
		'kamus',
		'algoritma',
		'    output(A(), S)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('const S float64 = 4'), `Expected global BASE ^ 2 = 4 after endfunction:\n${goCode}`);
	verifyGoProgram('audit-08d7daf-o2-29-real', goCode, '3 4');

	const intSrc = [
		'constant K : integer = 2',
		'procedure P()',
		'kamus',
		'    constant K : integer = 5',
		'algoritma',
		'    output(K)',
		'endprocedure',
		'constant N : integer = K ^ 3',
		'program UjiIntScope',
		'kamus',
		'    T : array [1..N] of integer',
		'algoritma',
		'    P()',
		'    T[8] <- N',
		'    output(T[8])',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(intSrc, 'strict'), []);
	const intGo = convertPseudocodeToGo(intSrc);
	assert.ok(intGo.includes('const N int = 8'), `Expected global K ^ 3 = 8 after endprocedure:\n${intGo}`);
	verifyGoProgram('audit-08d7daf-o2-29-int', intGo, '5\n8');
});

runTest('audit 08d7daf fix 2 (O2-33): converter joins function return arrow (-> and →) on next line cleanly', () => {
	const src = [
		'function jumlah(',
		'    x : integer,',
		'    y : integer',
		')',
		'-> integer',
		'algoritma',
		'    return x + y',
		'endfunction',
		'',
		'function kali(',
		'    a : real,',
		'    b : real',
		')',
		'→ real',
		'algoritma',
		'    return a * b',
		'endfunction',
		'',
		'function tambahSatu(n : integer)',
		'-> integer',
		'algoritma',
		'    return n + 1',
		'endfunction',
		'',
		'program UjiNextLineArrow',
		'kamus',
		'algoritma',
		'    output(jumlah(3, 4), kali(2.5, 4.0), tambahSatu(9))',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('TODO:'), `Must not emit TODO for next-line return arrows:\n${goCode}`);
	assert.ok(goCode.includes('func jumlah(x int, y int) int {'), `Expected joined func jumlah:\n${goCode}`);
	assert.ok(goCode.includes('func kali(a float64, b float64) float64 {'), `Expected joined func kali:\n${goCode}`);
	assert.ok(goCode.includes('func tambahSatu(n int) int {'), `Expected joined func tambahSatu:\n${goCode}`);
	verifyGoProgram('audit-08d7daf-o2-33', goCode, '7 10 10');
});

runTest('audit 08d7daf fix 3 (O2-32): power on compound real-alias expressions (x + 1) ^ 2 and (-x) ^ 2 compiles & runs in Go', () => {
	const src = [
		'type Desimal : real',
		'program UjiDesimalExprPow',
		'kamus',
		'    x, y, z : Desimal',
		'algoritma',
		'    x <- 2.5',
		'    y <- (x + 1) ^ 2',
		'    z <- (-x) ^ 2',
		'    output(y, z)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(
		goCode.includes('y = Desimal(math.Pow(float64(x + 1), float64(2)))'),
		`Expected float64 cast around (x + 1):\n${goCode}`
	);
	assert.ok(
		goCode.includes('z = Desimal(math.Pow(float64(-x), float64(2)))'),
		`Expected float64 cast around (-x):\n${goCode}`
	);
	verifyGoProgram('audit-08d7daf-o2-32-desimal-expr', goCode, '12.25 6.25');
});

runTest('audit 08d7daf fix 4 (O2-26): 3-line function headers without opening ( emit invalid-function-header, not missing-return-type', () => {
	const cases = [
		'function jumlah x : integer,\n    y : integer,\n    z : integer) -> integer',
		'function jumlah\n    x : integer,\n    y : integer) -> integer',
		'function jumlah x : integer\n    y : integer\n    z : integer) -> integer',
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const header of cases) {
			const doc = [header, 'algoritma', '    return x + y', 'endfunction'].join('\n');
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'invalid-function-header'),
				`[${mode}] 3-line '${header}' must emit invalid-function-header, got: ${JSON.stringify(issues)}`
			);
			assert.ok(
				!issues.some((iss) => iss.code === 'missing-return-type'),
				`[${mode}] 3-line '${header}' has -> integer so must NOT emit missing-return-type, got: ${JSON.stringify(issues)}`
			);
		}
	}
});

runTest('audit 08d7daf fix 5 (O2-34): malformed forward function in kamus with -> integer does not swallow next variable declaration', () => {
	const cases = [
		[
			'program UjiKamusForward',
			'kamus',
			'    function f(a : integer -> integer',
			'    hasil : integer',
			'algoritma',
			'    hasil <- 1',
			'    output(hasil)',
			'endprogram',
		].join('\n'),
		[
			'program UjiKamusForwardMulti',
			'kamus',
			'    function f(a : integer,',
			'        b : integer -> integer',
			'    hasil : integer',
			'algoritma',
			'    hasil <- 2',
			'    output(hasil)',
			'endprogram',
		].join('\n'),
	];

	for (const mode of ['strict', 'relaxed'] as const) {
		for (const doc of cases) {
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((iss) => iss.code === 'invalid-function-header'),
				`[${mode}] must flag invalid-function-header, got: ${JSON.stringify(issues)}`
			);
			assert.ok(
				!issues.some((iss) => iss.code === 'undeclared-variable'),
				`[${mode}] 'hasil' must remain declared in kamus (no undeclared-variable), got: ${JSON.stringify(issues)}`
			);
			assert.ok(
				!issues.some((iss) => iss.code === 'missing-return-type'),
				`[${mode}] must NOT emit missing-return-type when -> integer is present, got: ${JSON.stringify(issues)}`
			);
		}
	}
});

runTest('audit 1a31c8d fix 1 (O2-35): mixed real-alias (Desimal) and integer operations cast to Desimal with & without ^', () => {
	const src = [
		'type Desimal : real',
		'program UjiDesimalMixedInt',
		'kamus',
		'    x, y1, y2, y3, y4, y5 : Desimal',
		'    n : integer',
		'algoritma',
		'    x <- 2.5',
		'    n <- 1',
		'    y1 <- x + n',
		'    y2 <- n + x',
		'    y3 <- (x + n) ^ 2',
		'    y4 <- (n + x) ^ 2',
		'    y5 <- n',
		'    if x > n then',
		'        output(y1, y2, y3, y4, y5, x + n)',
		'    endif',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('y1 = x + Desimal(n)'), `Expected Desimal(n) in y1 = x + n:\n${goCode}`);
	assert.ok(goCode.includes('y2 = Desimal(n) + x'), `Expected Desimal(n) in y2 = n + x:\n${goCode}`);
	assert.ok(
		goCode.includes('y3 = Desimal(math.Pow(float64(x + Desimal(n)), float64(2)))'),
		`Expected Desimal(n) inside (x + n) ^ 2:\n${goCode}`
	);
	assert.ok(!goCode.includes('x + float64(n)'), `Must not emit mismatched x + float64(n):\n${goCode}`);
	verifyGoProgram('audit-1a31c8d-o2-35', goCode, '3.5 3.5 12.25 12.25 1 3.5');
});

runTest('audit 1a31c8d fix 2 (O2-34): multiline kamus forward function missing -> does not swallow subsequent var/const declarations', () => {
	const doc = [
		'program UjiKamusMultiMissingArrow',
		'kamus',
		'    function f(',
		'        a : integer',
		'    )',
		'    hasil : integer',
		'    constant K : integer = (2 + 3)',
		'algoritma',
		'    hasil <- K',
		'    output(hasil)',
		'endprogram',
	].join('\n');

	for (const mode of ['strict', 'relaxed'] as const) {
		const issues = analyzeTeluDocument(doc, mode);
		assert.ok(
			issues.some((iss) => iss.code === 'missing-return-type'),
			`[${mode}] must flag missing-return-type on f, got: ${JSON.stringify(issues)}`
		);
		assert.ok(
			!issues.some((iss) => iss.code === 'undeclared-variable'),
			`[${mode}] 'hasil' and 'K' must remain declared (no undeclared-variable), got: ${JSON.stringify(issues)}`
		);
	}
});

runTest('repeat-until without break/continue: nested flags, custom boolean type, user selesai collision, and pointer param', () => {
	const fibAndNestedSrc = [
		'type Logika : boolean',
		'',
		'procedure cekSampai(in/out ok : Logika, in/out cnt : integer)',
		'algoritma',
		'    repeat',
		'        cnt <- cnt + 1',
		'        if cnt >= 3 then',
		'            ok <- true',
		'        endif',
		'    until ok',
		'endprocedure',
		'',
		'program UjiRepeatNoBreak',
		'kamus',
		'    selesai, valid : Logika',
		'    selesai1, i, j, sum, cnt : integer',
		'algoritma',
		'    selesai <- false',
		'    valid <- false',
		'    selesai1 <- 10',
		'    sum <- 0',
		'    i <- 1',
		'    repeat',
		'        j <- 1',
		'        repeat',
		'            sum <- sum + i * j',
		'            j <- j + 1',
		'        until j > 2',
		'        i <- i + 1',
		'        if i > 2 then',
		'            selesai <- true',
		'        endif',
		'    until selesai',
		'    cnt <- 0',
		'    cekSampai(valid, cnt)',
		'    repeat',
		'        selesai1 <- selesai1 + 1',
		'    until selesai1 >= 12',
		'    output(sum, cnt, valid, selesai1)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(fibAndNestedSrc, 'strict'), []);
	const goCode = convertPseudocodeToGo(fibAndNestedSrc);
	assert.ok(!/\bbreak\b/.test(goCode), `Generated Go must NOT contain break:\n${goCode}`);
	assert.ok(!/\bcontinue\b/.test(goCode), `Generated Go must NOT contain continue:\n${goCode}`);
	assert.ok(goCode.includes('for selesai2 := false; !selesai2; {'), `Expected collision-safe selesai2:\n${goCode}`);
	assert.ok(goCode.includes('for selesai3 := false; !selesai3; {'), `Expected nested selesai3:\n${goCode}`);
	assert.ok(goCode.includes('if selesai {\n\t\t\tselesai2 = true'), `Expected custom-bool condition in if:\n${goCode}`);
	assert.ok(goCode.includes('if *ok {\n\t\t\tselesai2 = true'), `Expected pointer custom-bool condition in if:\n${goCode}`);
	verifyGoProgram('repeat-no-break-complex', goCode, '9 3 true 12');

	// Standard single + nested repeat without user `selesai` uses `selesai` and `selesai1`
	const cleanSrc = [
		'program UjiRepeatStandard',
		'kamus',
		'    a, b, total : integer',
		'algoritma',
		'    total <- 0',
		'    a <- 1',
		'    repeat',
		'        b <- 1',
		'        repeat',
		'            total <- total + 1',
		'            b <- b + 1',
		'        until b > 3',
		'        a <- a + 1',
		'    until a > 2',
		'    output(total)',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(cleanSrc, 'strict'), []);
	const cleanGo = convertPseudocodeToGo(cleanSrc);
	assert.ok(!/\bbreak\b/.test(cleanGo), `Must NOT contain break:\n${cleanGo}`);
	assert.ok(cleanGo.includes('for selesai := false; !selesai; {'), `Expected outer selesai:\n${cleanGo}`);
	assert.ok(cleanGo.includes('for selesai1 := false; !selesai1; {'), `Expected inner selesai1:\n${cleanGo}`);
	verifyGoProgram('repeat-no-break-standard', cleanGo, '6');
});

runTest('v1.0.1 fix 1 (M26-01): input(...) for char handles consecutive chars, spaces, post-integer, and Windows CRLF newlines', () => {
	const singleAndLoopSrc = [
		'type Huruf : char',
		'',
		'procedure bacaChar(out ch : char)',
		'algoritma',
		'    input(ch)',
		'endprocedure',
		'',
		'program HitungGo',
		'kamus',
		'    c : char',
		'    h : Huruf',
		'    T : array [1..2] of char',
		'    counter, flag, spaces : integer',
		'algoritma',
		'    input(c)',
		'    counter <- 0',
		'    flag <- 0',
		'    spaces <- 0',
		'    while c != \'.\' do',
		'        if c == \' \' then',
		'            spaces <- spaces + 1',
		'        endif',
		'        if c == \'g\' then',
		'            flag <- 1',
		'        else if flag == 1 and c == \'o\' then',
		'            flag <- 0',
		'            counter <- counter + 1',
		'        else',
		'            flag <- 0',
		'        endif',
		'        input(c)',
		'    endwhile',
		'    bacaChar(T[1])',
		'    input(h)',
		'    output(counter, spaces, T[1], h)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(singleAndLoopSrc, 'strict'), []);
	const goCode = convertPseudocodeToGo(singleAndLoopSrc);
	assert.ok(goCode.includes('func readChar(skipSpace bool) rune {'), `Expected readChar helper:\n${goCode}`);
	assert.ok(goCode.includes('c = readChar(false)'), `Expected c = readChar(false):\n${goCode}`);
	assert.ok(goCode.includes('*ch = readChar(false)'), `Expected pointer char readChar:\n${goCode}`);
	assert.ok(goCode.includes('h = Huruf(readChar(false))'), `Expected custom char alias cast:\n${goCode}`);
	// Consecutive chars + space preservation + Windows CRLF newlines between subsequent char inputs
	verifyGoProgram('v101-m26-01-char-loop-crlf', goCode, '3 2 Q K', 'Ini go langgolanggo.\r\nQ\r\nK\r\n');
	verifyGoProgram('v101-m26-01-char-loop-seq', goCode, '3 0 Q K', 'Inigolanggolanggo.QK\n');

	// Post-integer char input (Modul 2.5 #3 pattern) + consecutive chars with Windows CRLF & Unix LF
	const afterIntSrc = [
		'program UjiCharAfterInt',
		'kamus',
		'    n1, n2, n3 : integer',
		'    c1, c2, c3, a, b, m : char',
		'    readChar : integer',
		'algoritma',
		'    readChar <- 7',
		'    input(n1, n2)',
		'    input(c1)',
		'    input(c2)',
		'    input(c3)',
		'    input(a, b)',
		'    input(n3, m)',
		'    output(readChar, n1, n2, c1, c2, c3, a, b, n3, m)',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(afterIntSrc, 'strict'), []);
	const afterIntGo = convertPseudocodeToGo(afterIntSrc);
	assert.ok(
		afterIntGo.includes('func readChar_(skipSpace bool) rune {'),
		`Expected collision-safe readChar_ when user declares readChar:\n${afterIntGo}`
	);
	// Windows CRLF after integers, consecutive SNO, space-separated A b, CRLF between n3 and m
	verifyGoProgram(
		'v101-m26-01-after-int-crlf',
		afterIntGo,
		'7 10 20 S N O A b 42 Z',
		'10 20\r\nSNO\r\nA b\r\n42\r\nZ\r\n'
	);
	// Windows CRLF between each individual char + mixed space-separated n3 m + consecutive Ab
	verifyGoProgram(
		'v101-m26-01-each-line-crlf',
		afterIntGo,
		'7 10 20 S N O A b 42 Z',
		'10 20\r\nS\r\nN\r\nO\r\nAb\r\n42  Z\r\n'
	);
	// Unix LF
	verifyGoProgram(
		'v101-m26-01-after-int-lf',
		afterIntGo,
		'7 10 20 S N O A b 42 Z',
		'10 20\nSNO\nA\nb\n42 Z\n'
	);
});

runTest('v1.0.1 fix 2 (M26-05): kamus validates variable types; karakter/logikal accepted in relaxed and rejected in strict', () => {
	const indoTypesSrc = [
		'type AliasKar : karakter',
		'type RecIndo <',
		'    simbol : karakter',
		'    aktif : logikal',
		'>',
		'function cek(a : karakter) -> logikal',
		'algoritma',
		'    return a == \'A\'',
		'endfunction',
		'program UjiTipeIndo',
		'kamus',
		'    c : karakter',
		'    b : logikal',
		'    arr : array [1..2] of karakter',
		'algoritma',
		'    input(c)',
		'    arr[1] <- c',
		'    b <- cek(arr[1])',
		'    output(c, b)',
		'endprogram',
	].join('\n');

	const strictIssues = analyzeTeluDocument(indoTypesSrc, 'strict');
	assert.ok(
		strictIssues.filter((i) => i.code === 'non-standard-type').length >= 5,
		`Strict mode must flag non-standard-type for karakter/logikal, got: ${JSON.stringify(strictIssues)}`
	);
	assert.deepEqual(
		analyzeTeluDocument(indoTypesSrc, 'relaxed'),
		[],
		'Relaxed mode must accept karakter and logikal cleanly'
	);

	const goCode = convertPseudocodeToGo(indoTypesSrc);
	assert.ok(goCode.includes('var c rune'), `Expected karakter -> rune:\n${goCode}`);
	assert.ok(goCode.includes('var b bool'), `Expected logikal -> bool:\n${goCode}`);
	assert.ok(goCode.includes('c = readChar(false)'), `Expected karakter input to use readChar:\n${goCode}`);
	assert.ok(goCode.includes('string(c)'), `Expected karakter output to wrap string(c):\n${goCode}`);
	verifyGoProgram('v101-m26-05-indo-types', goCode, 'A true', 'A\r\n');

	const typoKamusSrc = [
		'program UjiTypoKamus',
		'kamus',
		'    x : interger',
		'    T : array [1..3] of strng',
		'algoritma',
		'    x <- 1',
		'    output(x)',
		'endprogram',
	].join('\n');
	const strictTypo = analyzeTeluDocument(typoKamusSrc, 'strict');
	assert.equal(
		strictTypo.filter((i) => i.code === 'unknown-type' && i.severity === 'error').length,
		2,
		`Strict mode must flag 2 unknown-type errors in kamus, got: ${JSON.stringify(strictTypo)}`
	);
	assert.ok(
		!strictTypo.some((i) => i.code === 'undeclared-variable'),
		'Declared variable with typo type must not trigger cascading undeclared-variable'
	);
	const relaxedTypo = analyzeTeluDocument(typoKamusSrc, 'relaxed');
	assert.equal(
		relaxedTypo.filter((i) => i.code === 'unknown-type' && i.severity === 'warning').length,
		2,
		`Relaxed mode must flag 2 unknown-type warnings in kamus, got: ${JSON.stringify(relaxedTypo)}`
	);
});

runTest('v1.0.1 fix 3 (M26-04): untyped constants (const PI = 3.14159, constant MARKER = "AKHIR") lint & compile cleanly', () => {
	const src = [
		'const PI = 3.14',
		'constant N = 2 ^ 3',
		'',
		'program UjiConstUntyped',
		'kamus',
		'    constant MARKER = "AKHIR"',
		'    const CH = \'Z\'',
		'    const HALF = 1 / 2',
		'    r : real',
		'    T : array [1..N] of integer',
		'algoritma',
		'    r <- 2.0',
		'    T[N] <- 99',
		'    output(PI * r, MARKER, CH, HALF, T[N])',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	assert.deepEqual(analyzeTeluDocument(src, 'relaxed'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('TODO:'), `Untyped constants must not emit TODO:\n${goCode}`);
	assert.ok(goCode.includes('const PI = 3.14'), `Expected untyped const PI:\n${goCode}`);
	assert.ok(goCode.includes('const N = 8'), `Expected folded untyped const N = 8:\n${goCode}`);
	assert.ok(goCode.includes('const MARKER = "AKHIR"'), `Expected untyped const MARKER:\n${goCode}`);
	assert.ok(!goCode.includes('"math"'), 'Folded untyped constant power must not emit unused math import');
	verifyGoProgram('v101-m26-04-untyped-const', goCode, '6.28 AKHIR Z 0.5 99');

	const malformedConst = [
		'program UjiBadConst',
		'kamus',
		'    constant X',
		'    constant Y : integer =',
		'    constant Z : interger = 5',
		'algoritma',
		'    output(X, Y, Z)',
		'endprogram',
	].join('\n');
	const badIssues = analyzeTeluDocument(malformedConst, 'strict');
	assert.ok(
		badIssues.filter((i) => i.code === 'invalid-declaration').length === 2,
		`Malformed constants must flag invalid-declaration, got: ${JSON.stringify(badIssues)}`
	);
	assert.ok(
		badIssues.some((i) => i.code === 'unknown-type'),
		`Unknown constant type must flag unknown-type, got: ${JSON.stringify(badIssues)}`
	);
});

runTest('v1.0.1 fix 4 (M26-06): Tel-U type casts (integer/real/char) and mixed cast expressions compile & run in Go', () => {
	const src = [
		'program UjiCasting',
		'kamus',
		'    pi, f, a, b, halfLen : real',
		'    n, r : integer',
		'    c : char',
		'    s : string',
		'algoritma',
		'    pi <- 3.9',
		'    n <- integer(pi)',
		'    r <- int(2020.0) mod 19',
		'    f <- real(n)',
		'    c <- char(65)',
		'    a <- int(pi) + 0.5',
		'    b <- float64(n) ^ 2',
		'    s <- "Telkom"',
		'    halfLen <- len(s) / 2',
		'    output(n, r, f, c, a, b, halfLen)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('n = int(pi)'), `Expected integer(pi) -> int(pi):\n${goCode}`);
	assert.ok(goCode.includes('f = float64(n)'), `Expected real(n) -> float64(n):\n${goCode}`);
	assert.ok(goCode.includes('c = rune(65)'), `Expected char(65) -> rune(65):\n${goCode}`);
	assert.ok(goCode.includes('a = float64(int(pi)) + 0.5'), `Expected int(pi) promoted to float64:\n${goCode}`);
	assert.ok(goCode.includes('halfLen = float64(len(s)) / 2'), `Expected len(s) promoted to float64:\n${goCode}`);
	verifyGoProgram('v101-m26-06-casting', goCode, '3 6 3 A 3.5 9 3');
});

runTest('v1.0.1 fix 5 (M26-07): bitwise &^ stays intact without math.Pow and ! gives clear guidance toward not', () => {
	const bitwiseSrc = [
		'program UjiBitClear',
		'kamus',
		'    a, b, r1, r2 : integer',
		'algoritma',
		'    a <- 10',
		'    b <- 3',
		'    r1 <- a | b',
		'    r2 <- a &^ b',
		'    output(r1, r2)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(bitwiseSrc, 'strict'), []);
	const goCode = convertPseudocodeToGo(bitwiseSrc);
	assert.ok(goCode.includes('r2 = a &^ b'), `Expected bitwise &^ preserved:\n${goCode}`);
	assert.ok(!goCode.includes('math.Pow'), 'Bitwise &^ must NOT be converted to math.Pow');
	assert.ok(!goCode.includes('"math"'), 'Must NOT emit unused math import for &^');
	verifyGoProgram('v101-m26-07-bitclear', goCode, '11 8');

	const bangSrc = [
		'program UjiBang',
		'kamus',
		'    ok : boolean',
		'algoritma',
		'    ok <- !false',
		'    output(ok)',
		'endprogram',
	].join('\n');
	const bangIssues = analyzeTeluDocument(bangSrc, 'strict');
	assert.ok(
		bangIssues.some((i) => i.code === 'invalid-expression' && i.message.includes("'not'")),
		`Expected clear guidance to use 'not' instead of '!', got: ${JSON.stringify(bangIssues)}`
	);
});

runTest('v1.0.1 fix 6 (O2-36): named real alias (Desimal) assigned/returned into plain real (float64) and vice versa compiles & runs', () => {
	const src = [
		'type Desimal : real',
		'type Harga : real',
		'',
		'function keReal(d : Desimal, k : integer) -> real',
		'algoritma',
		'    return d + k',
		'endfunction',
		'',
		'procedure cetakReal(in r : real)',
		'algoritma',
		'    output(r)',
		'endprocedure',
		'',
		'program UjiO236',
		'kamus',
		'    x, y : Desimal',
		'    h : Harga',
		'    n : integer',
		'    r1, r2, r3, r4, r5, r6, r7 : real',
		'algoritma',
		'    x <- 2.5',
		'    y <- 1.5',
		'    n <- 1',
		'    r1 <- x',
		'    r2 <- x + n',
		'    r3 <- n + x',
		'    r4 <- x + y',
		'    r5 <- -x',
		'    r6 <- (x + n) ^ 2',
		'    r7 <- x + r1',
		'    y <- r1',
		'    h <- x',
		'    cetakReal(x + n)',
		'    output(r1, r2, r3, r4, r5, r6, r7, y, h, keReal(x, n))',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('r1 = float64(x)'), `Expected float64(x):\n${goCode}`);
	assert.ok(goCode.includes('r2 = float64(x + Desimal(n))'), `Expected float64(x + Desimal(n)):\n${goCode}`);
	assert.ok(goCode.includes('r7 = float64(x) + r1'), `Expected float64(x) + r1:\n${goCode}`);
	assert.ok(goCode.includes('y = Desimal(r1)'), `Expected Desimal(r1):\n${goCode}`);
	assert.ok(goCode.includes('h = Harga(x)'), `Expected Harga(x):\n${goCode}`);
	assert.ok(goCode.includes('return float64(d + Desimal(k))'), `Expected return float64(d + Desimal(k)):\n${goCode}`);
	verifyGoProgram('v101-o2-36-desimal-to-real', goCode, '3.5\n2.5 3.5 3.5 4 -2.5 12.25 5 2.5 2.5 3.5');
});

runTest('v1.0.1 fix 7 (O2-38 & O2-39): integer(3.9) / fractional const casts compile and const LETTER = char(65) prints A', () => {
	const src = [
		'const PI = 3.14',
		'constant HALF : real = 1 / 2',
		'const TRUNC_LIT = integer(3.9)',
		'const TRUNC_PI : integer = int(PI + 1.5)',
		'const TRUNC_DIV = integer(5 div 2 + 0.5)',
		'const LETTER = char(65)',
		'const NEXT_LETTER = \'A\' + 1',
		'const COPY_LETTER = LETTER',
		'',
		'program UjiO238O239',
		'kamus',
		'    a, b, c, d, e, g, h, j, k, m, x : integer',
		'    f : real',
		'    T : array [1..TRUNC_LIT] of integer',
		'algoritma',
		'    x <- 5',
		'    a <- integer(3.9)',
		'    b <- integer(-3.9)',
		'    c <- int(PI)',
		'    d <- integer(HALF + 2.4)',
		'    e <- integer(2.5 ^ 2)',
		'    g <- integer(5 div 2 + 0.5)',
		'    h <- integer(-5 div 2 + 0.5)',
		'    j <- integer(7 mod 3 + 0.9)',
		'    k <- integer(2 ^ 3 div 3 + 0.5)',
		'    m <- integer(x div 2 + 0.5)',
		'    f <- integer(3.9) + 0.5',
		'    T[TRUNC_LIT] <- 77',
		'    output(a, b, c, d, e, f, TRUNC_LIT, TRUNC_PI, T[3], LETTER, NEXT_LETTER, COPY_LETTER)',
		'    output(g, h, j, k, m, TRUNC_DIV, integer(5 div 2 + 0.5))',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(goCode.includes('a = int(3)'), `Expected integer(3.9) -> int(3):\n${goCode}`);
	assert.ok(goCode.includes('b = int(-3)'), `Expected integer(-3.9) -> int(-3):\n${goCode}`);
	assert.ok(goCode.includes('c = int(3)'), `Expected int(PI) -> int(3):\n${goCode}`);
	assert.ok(goCode.includes('e = int(6)'), `Expected integer(2.5 ^ 2) -> int(6):\n${goCode}`);
	assert.ok(goCode.includes('g = int(2)'), `Expected integer(5 div 2 + 0.5) -> int(2):\n${goCode}`);
	assert.ok(goCode.includes('h = int(-1)'), `Expected integer(-5 div 2 + 0.5) -> int(-1):\n${goCode}`);
	assert.ok(goCode.includes('j = int(1)'), `Expected integer(7 mod 3 + 0.9) -> int(1):\n${goCode}`);
	assert.ok(goCode.includes('k = int(2)'), `Expected integer(2 ^ 3 div 3 + 0.5) -> int(2):\n${goCode}`);
	assert.ok(!goCode.includes('"math"'), `Constant integer(2.5 ^ 2) and integer(2 ^ 3 div 3 + 0.5) must not emit unused math import:\n${goCode}`);
	assert.ok(goCode.includes('string(LETTER)'), `Expected const LETTER = char(65) wrapped in string(LETTER):\n${goCode}`);
	assert.ok(goCode.includes('string(NEXT_LETTER)'), `Expected const NEXT_LETTER wrapped in string():\n${goCode}`);
	assert.ok(goCode.includes('string(COPY_LETTER)'), `Expected const COPY_LETTER wrapped in string():\n${goCode}`);
	verifyGoProgram('v101-o2-38-o2-39', goCode, '3 -3 3 2 6 3.5 3 4 77 A B A\n2 -1 1 2 2 2 2');
});

runTest('v1.0.1 fix 8 (M26-11): docs/telu-syntax-spec.md matches strict vs relaxed rules empirically', () => {
	const specPath = path.resolve(__dirname, '..', '..', 'docs', 'telu-syntax-spec.md');
	const specText = fs.readFileSync(specPath, 'utf8');
	assert.ok(specText.includes('`<-`, `←`, maupun `=`'), 'Spec must document unified assignment operators in strict mode');
	assert.ok(specText.includes('`karakter` → `char`, `logikal` → `boolean`'), 'Spec must document relaxed Indonesian type aliases');
	assert.ok(specText.includes('const MARKER = "AKHIR"'), 'Spec must document untyped constants');
	assert.ok(specText.includes('integer(x)'), 'Spec must document Tel-U casting');
	assert.ok(specText.includes('for selesai := false; !selesai;'), 'Spec must document repeat-until without break');

	// Verify repeat-until generates Go without break/continue and stops when condition is met
	const repeatSpecSrc = [
		'program UjiSpecRepeatM2611',
		'kamus',
		'    x, total : integer',
		'algoritma',
		'    x <- 0',
		'    total <- 0',
		'    repeat',
		'        x <- x + 1',
		'        total <- total + x',
		'    until x == 4',
		'    output(x, total)',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(repeatSpecSrc, 'strict'), []);
	const repeatSpecGo = convertPseudocodeToGo(repeatSpecSrc);
	assert.ok(!/\bbreak\b/.test(repeatSpecGo), `M26-11 repeat-until Go output must NOT contain break:\n${repeatSpecGo}`);
	assert.ok(!/\bcontinue\b/.test(repeatSpecGo), `M26-11 repeat-until Go output must NOT contain continue:\n${repeatSpecGo}`);
	assert.ok(
		repeatSpecGo.includes('for selesai := false; !selesai; {'),
		`M26-11 repeat-until Go output must use boolean sentinel loop:\n${repeatSpecGo}`
	);
	verifyGoProgram('v101-m26-11-repeat-until-no-break', repeatSpecGo, '4 10');

	// Verify strict vs relaxed behavior matches the spec
	const unifiedStrictSrc = [
		'program UjiSpecM2611',
		'kamus',
		'    const K = 10',
		'    x : integer',
		'algoritma',
		'    x = K',
		'    if x == 10 then',
		'        print(x)',
		'    elseif x == 20 then',
		'        write(x)',
		'    endif',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(unifiedStrictSrc, 'strict'), [], 'Unified =/const/print/elseif must pass strict mode per updated spec');
	assert.deepEqual(analyzeTeluDocument(unifiedStrictSrc, 'relaxed'), [], 'Unified =/const/print/elseif must pass relaxed mode per updated spec');

	// Strict rejects missing endprogram & karakter/logikal; relaxed accepts both
	const relaxedOnlySrc = [
		'program UjiRelaxedOnly',
		'kamus',
		'    c : karakter',
		'    ok : logikal',
		'algoritma',
		'    c = \'A\'',
		'    ok = true',
		'    output(c, ok)',
	].join('\n');
	const strictIssues = analyzeTeluDocument(relaxedOnlySrc, 'strict');
	assert.ok(strictIssues.some((i) => i.code === 'unclosed-block'), 'Strict must require endprogram');
	assert.ok(strictIssues.some((i) => i.code === 'non-standard-type'), 'Strict must flag karakter/logikal');
	assert.deepEqual(analyzeTeluDocument(relaxedOnlySrc, 'relaxed'), [], 'Relaxed must accept missing endprogram and karakter/logikal');
});

runTest('v1.0.1 fix 9 (O2-44): difference of two chars (const L = \'C\' - \'A\') is integer while char +/- int stays char', () => {
	const src = [
		"const C1 = 'A'",
		"const C2 = 'C'",
		"const L = 'C' - 'A'",
		'const D = C2 - C1',
		"const ALPHA_LEN = 'z' - 'a' + 1",
		"const NEXT = 'A' + 1",
		"const PREV = 'C' - 1",
		"const SHIFTED = 'A' + L",
		'const COPY_L = L',
		'',
		'program UjiO244',
		'kamus',
		'    half : real',
		'algoritma',
		'    half <- L / 2',
		"    output(L, D, ALPHA_LEN, COPY_L, half, NEXT, PREV, SHIFTED, 'C' - 'A')",
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('string(L)'), `const L = 'C' - 'A' must NOT be wrapped in string(L):\n${goCode}`);
	assert.ok(!goCode.includes('string(D)'), `const D = C2 - C1 must NOT be wrapped in string(D):\n${goCode}`);
	assert.ok(!goCode.includes('string(ALPHA_LEN)'), `const ALPHA_LEN must NOT be wrapped in string():\n${goCode}`);
	assert.ok(!goCode.includes('string(COPY_L)'), `const COPY_L must NOT be wrapped in string():\n${goCode}`);
	assert.ok(goCode.includes('string(NEXT)'), `const NEXT = 'A' + 1 must stay char:\n${goCode}`);
	assert.ok(goCode.includes('string(PREV)'), `const PREV = 'C' - 1 must stay char:\n${goCode}`);
	assert.ok(goCode.includes('string(SHIFTED)'), `const SHIFTED = 'A' + L must stay char:\n${goCode}`);
	verifyGoProgram('v101-o2-44-char-diff', goCode, '2 2 26 2 1 B B C 2');
});

runTest('v1.1.0 depend on (1/5): Audit #53 repro prints only matching branch without break/continue', () => {
	const reproSrc = [
		'program UjiReproDependOn',
		'kamus',
		'    x : integer',
		'algoritma',
		'    input(x)',
		'    depend on x',
		'        1 :',
		'            output(1)',
		'        otherwise :',
		'            output(0)',
		'    end',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(reproSrc, 'strict'), []);
	assert.deepEqual(analyzeTeluDocument(reproSrc, 'relaxed'), []);
	const goCode = convertPseudocodeToGo(reproSrc);
	assert.ok(!goCode.includes('TODO:'), `Must not emit TODO for depend on:\n${goCode}`);
	assert.ok(!/\bbreak\b/.test(goCode), `Must not emit break:\n${goCode}`);
	assert.ok(!/\bcontinue\b/.test(goCode), `Must not emit continue:\n${goCode}`);
	assert.ok(goCode.includes('switch x {'), `Expected switch x {:\n${goCode}`);
	assert.ok(goCode.includes('case 1:'), `Expected case 1::\n${goCode}`);
	assert.ok(goCode.includes('default:'), `Expected default::\n${goCode}`);
	verifyGoProgram('v110-depend-repro-1', goCode, '1', '1\n');
	verifyGoProgram('v110-depend-repro-other', goCode, '0', '99\n');
});

runTest('v1.1.0 depend on (2/5): inline & multiline branches, multi-value cases, otherwise/default, end/endcase, and quoted colons/commas', () => {
	const src = [
		'function klasifikasi(tanaman : string) -> string',
		'algoritma',
		'    depend on (tanaman)',
		'        "nepenthes", "drosera" : return "karnivora-asli"',
		'        "venus", "sarracenia" : return "karnivora-luar"',
		'        default : return "bukan"',
		'    endcase',
		'endfunction',
		'',
		'program UjiDependVariants',
		'kamus',
		'    n : integer',
		'    c : char',
		'    tag : string',
		'algoritma',
		'    n <- 2',
		'    depend on n',
		'        1, 2, 3 : tag <- "kecil:ok"',
		'        4 :',
		'            tag <- "empat"',
		'        otherwise :',
		'            tag <- "lain"',
		'    end',
		'    c <- \':\'',
		'    depend on c',
		'        \':\' : output("titik-dua:ok")',
		'        \',\', \';\' : output("pemisah")',
		'        default : output("lain")',
		'    endcase',
		'    output(tag, klasifikasi("drosera"), klasifikasi("venus"), klasifikasi("karedok"))',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('TODO:'), `Must not emit TODO:\n${goCode}`);
	assert.ok(!/\bbreak\b|\bcontinue\b/.test(goCode), `Must not use break/continue:\n${goCode}`);
	assert.ok(goCode.includes('case "nepenthes", "drosera":'), `Expected multi-value string case:\n${goCode}`);
	assert.ok(goCode.includes('case 1, 2, 3:'), `Expected multi-value int case:\n${goCode}`);
	assert.ok(goCode.includes("case ':':"), `Expected quoted colon case:\n${goCode}`);
	assert.ok(goCode.includes("case ',', ';':"), `Expected quoted comma case:\n${goCode}`);
	verifyGoProgram(
		'v110-depend-variants',
		goCode,
		'titik-dua:ok\nkecil:ok karnivora-asli karnivora-luar bukan'
	);
});

runTest('v1.1.0 depend on (3/5): nested depend on, control flow inside cases, complex expressions, type alias, and pointer params', () => {
	const src = [
		'type Kode : integer',
		'type Item <',
		'    kode : Kode',
		'>',
		'',
		'function geser(v : integer) -> integer',
		'algoritma',
		'    return v + 1',
		'endfunction',
		'',
		'procedure ubah(in/out p : integer)',
		'algoritma',
		'    depend on p',
		'        10 : p <- 20',
		'        otherwise : p <- 99',
		'    end',
		'endprocedure',
		'',
		'program UjiDependNestedComplex',
		'kamus',
		'    a, b, i, p, res : integer',
		'    T : array [1..3] of integer',
		'    it : Item',
		'algoritma',
		'    a <- 7',
		'    b <- 6',
		'    T[1] <- 2',
		'    it.kode <- 4',
		'    res <- 0',
		'    depend on (a + b) mod 4',
		'        0 :',
		'            res <- 100',
		'        1 :',
		'            if a > b then',
		'                depend on T[1]',
		'                    1 : res <- 11',
		'                    2 :',
		'                        for i <- 1 to 3 do',
		'                            res <- res + i',
		'                        endfor',
		'                    default : res <- 99',
		'                endcase',
		'            endif',
		'        otherwise :',
		'            res <- -1',
		'    end',
		'    depend on it.kode',
		'        2 ^ 2 : res <- res + 10',
		'        otherwise : res <- res + 0',
		'    endcase',
		'    depend on geser(1) + 1',
		'        3 : res <- res + 5',
		'        default : res <- 0',
		'    end',
		'    p <- 10',
		'    ubah(p)',
		'    output(res, p)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('TODO:'), `Must not emit TODO:\n${goCode}`);
	assert.ok(!/\bbreak\b|\bcontinue\b/.test(goCode), `Must not use break/continue:\n${goCode}`);
	assert.ok(goCode.includes('switch (a + b) % 4 {'), `Expected complex mod switch:\n${goCode}`);
	assert.ok(goCode.includes('switch *p {'), `Expected pointer deref in switch:\n${goCode}`);
	assert.ok(
		goCode.includes('case Kode(math.Pow(float64(2), float64(2))):'),
		`Expected Kode-cast power case:\n${goCode}`
	);
	verifyGoProgram('v110-depend-nested-complex', goCode, '21 20');
});

runTest('v1.1.0 depend on (4/5): linter catches invalid headers, case labels, duplicate default, statement-before-case, and mismatched/unclosed blocks', () => {
	const checkCodes = (doc: string, expectedCode: string, label: string): void => {
		for (const mode of ['strict', 'relaxed'] as const) {
			const issues = analyzeTeluDocument(doc, mode);
			assert.ok(
				issues.some((i) => i.code === expectedCode),
				`[${mode}] ${label} must flag ${expectedCode}, got: ${JSON.stringify(issues)}`
			);
		}
	};

	// Unclosed depend on
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1 : output(1)\nendprogram',
		'unclosed-block',
		'unclosed depend on'
	);

	// Mismatched close: depend on closed with endif
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1 : output(1)\n    endif\nendprogram',
		'mismatched-block-close',
		'depend on closed with endif'
	);

	// Mismatched close: if closed with end
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    if x > 0 then\n        output(1)\n    end\nendprogram',
		'mismatched-block-close',
		'if closed with end'
	);

	// Stray endcase inside program vs top-level unexpected endcase
	checkCodes(
		'program P\nkamus\nalgoritma\n    endcase\nendprogram',
		'mismatched-block-close',
		'stray endcase inside program'
	);
	checkCodes('endcase', 'unexpected-block-close', 'top-level unexpected endcase');

	// Missing expression on depend on
	checkCodes(
		'program P\nkamus\nalgoritma\n    depend on\n    end\nendprogram',
		'missing-condition',
		'missing expression on depend on'
	);

	// Trailing colon on depend on header
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x :\n        1 : output(1)\n    end\nendprogram',
		'invalid-depend-header',
		'trailing colon on depend on header'
	);

	// Duplicate otherwise/default
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        otherwise : output(1)\n        default : output(2)\n    end\nendprogram',
		'duplicate-default',
		'duplicate otherwise + default'
	);

	// Empty comma item & otherwise mixed with value & otherwise missing colon
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1, , 2 : output(1)\n    end\nendprogram',
		'invalid-case-label',
		'empty comma item'
	);
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        otherwise, 1 : output(1)\n    end\nendprogram',
		'invalid-case-label',
		'otherwise mixed with case value'
	);
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        otherwise\n            output(0)\n    end\nendprogram',
		'invalid-case-label',
		'otherwise missing colon'
	);

	// Statement before first case
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        output(1)\n        1 : output(2)\n    end\nendprogram',
		'statement-before-case',
		'statement before first case'
	);

	// otherwise: outside depend on
	checkCodes(
		'program P\nkamus\nalgoritma\n    otherwise : output(0)\nendprogram',
		'unexpected-case-label',
		'otherwise outside depend on'
	);

	// Inline control flow inside case
	checkCodes(
		'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1 : if x > 0 then\n    end\nendprogram',
		'inline-block',
		'inline if inside case'
	);

	// Undeclared variable in header, case value, and inline statement
	const undeclDoc = [
		'program P',
		'kamus',
		'    x : integer',
		'algoritma',
		'    x <- 1',
		'    depend on badHeader',
		'        badCase : output(badInline)',
		'    end',
		'endprogram',
	].join('\n');
	const undeclIssues = analyzeTeluDocument(undeclDoc, 'strict').filter(
		(i) => i.code === 'undeclared-variable'
	);
	assert.equal(
		undeclIssues.length,
		3,
		`Expected 3 undeclared-variable warnings (header, case, inline), got: ${JSON.stringify(undeclIssues)}`
	);
});

runTest('v1.1.0 depend on (5/5): legacy identifiers (depend/on/end/otherwise/default), context-safe hover, and zero Orang 1 snippet duplication', () => {
	// Legacy identifiers must stay valid in linter & Go converter
	const legacyIdentSrc = [
		'function endValue(default : integer) -> integer',
		'algoritma',
		'    return default + 1',
		'endfunction',
		'',
		'program UjiLegacyIdents',
		'kamus',
		'    depend, on, end, default : integer',
		'    otherwise : boolean',
		'algoritma',
		'    depend <- 1',
		'    on <- 2',
		'    end <- depend + on',
		'    default <- endValue(end)',
		'    otherwise <- default == 4',
		'    output(depend, on, end, default, otherwise)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(legacyIdentSrc, 'strict'), []);
	const legacyGo = convertPseudocodeToGo(legacyIdentSrc);
	assert.ok(legacyGo.includes('default_'), `Go reserved 'default' must be sanitized:\n${legacyGo}`);
	verifyGoProgram('v110-legacy-idents', legacyGo, '1 2 3 4 true');

	// Hover resolution: matches depend on, otherwise:, default:, standalone end, endcase; ignores variable uses
	assert.equal(extractHoverTokenFromLine('    depend on x', 6)?.token, 'depend on');
	assert.equal(extractHoverTokenFromLine('    depend on x', 12)?.token, 'depend on');
	assert.ok(findSyntaxEntry('depend on')?.goEquivalent.includes('switch'));
	assert.equal(extractHoverTokenFromLine('        otherwise : output(0)', 10)?.token, 'otherwise');
	assert.equal(extractHoverTokenFromLine('        default : output(0)', 10)?.token, 'default');
	assert.equal(extractHoverTokenFromLine('    end', 5)?.token, 'end');
	assert.equal(extractHoverTokenFromLine('    endcase', 6)?.token, 'endcase');

	assert.equal(extractHoverTokenFromLine('    end <- 10', 5), undefined, 'variable end must not show depend-on hover');
	assert.equal(extractHoverTokenFromLine('    default : integer', 6), undefined, 'kamus default var must not show switch hover');
	assert.equal(extractHoverTokenFromLine('    otherwise <- true', 6), undefined, 'variable otherwise must not show switch hover');
	assert.equal(findSyntaxEntry('depend'), undefined, 'standalone identifier depend must not trigger keyword hover');

	// Autocomplete deduplication with Orang 1 snippets (`depend`, `dependon`, `dependcase`, `switch`)
	const staticManaged = new Set(['program', 'type', 'procedure', 'function', 'if', 'else if', 'for', 'while', 'repeat']);
	const orang1Prefixes = new Set(['depend', 'dependon', 'dependcase', 'switch']);
	const emptyPrefixes = new Set<string>();
	assert.equal(
		isKeywordManagedBySnippets('depend on', staticManaged, orang1Prefixes),
		true,
		'depend on keyword must be suppressed when Orang 1 depend/dependon snippets are loaded'
	);
	assert.equal(
		isKeywordManagedBySnippets('depend on', staticManaged, emptyPrefixes),
		false,
		'depend on keyword should remain available when Orang 1 snippets are not yet present'
	);
	for (const kw of ['otherwise', 'default', 'end', 'endcase']) {
		assert.equal(
			isKeywordManagedBySnippets(kw, staticManaged, orang1Prefixes),
			false,
			`'${kw}' must stay suggested in algoritma without duplicating Orang 1 snippets`
		);
	}
});

runTest('v1.1.0 audit #55-58 (O2-41 & O2-40): depend on(x) without space and variable `end` in expressions/case labels build & run', () => {
	const src = [
		'type Data <',
		'    end : integer',
		'>',
		'',
		'program UjiO241O240',
		'kamus',
		'    x, end, res : integer',
		'    data : Data',
		'algoritma',
		'    input(x)',
		'    end <- 2',
		'    data.end <- 3',
		'    res <- 0',
		'    depend on(x)',
		'        1 : res <- 10',
		'        end : res <- 20',
		'        otherwise : res <- 30',
		'    end',
		'    depend on x',
		'        1 : end <- end + 0',
		'        otherwise : end <- end',
		'    end',
		'    depend on end',
		'        2 : res <- res + 1',
		'        otherwise : res <- res + 100',
		'    end',
		'    depend on data.end',
		'        3 : res <- res + 2',
		'        otherwise : res <- res + 200',
		'    endcase',
		'    depend on x + end',
		'        3 : res <- res + 4',
		'        4 : res <- res + 8',
		'        otherwise : res <- res + 400',
		'    end',
		'    depend on((x + 1) mod 2) // end',
		'        0 : res <- res + 16',
		'        1 : res <- res + 32',
		'    end',
		'    output(res)',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(src, 'strict'), []);
	assert.deepEqual(analyzeTeluDocument(src, 'relaxed'), []);
	const goCode = convertPseudocodeToGo(src);
	assert.ok(!goCode.includes('TODO:'), `depend on(x) and depend on end must not emit TODO:\n${goCode}`);
	assert.ok(goCode.includes('switch x {'), `depend on(x) must emit switch x {:\n${goCode}`);
	assert.ok(goCode.includes('switch end {'), `depend on end must emit switch end {:\n${goCode}`);
	assert.ok(goCode.includes('switch data.end {'), `depend on data.end must emit switch data.end {:\n${goCode}`);
	assert.ok(goCode.includes('switch x + end {'), `depend on x + end must emit switch x + end {:\n${goCode}`);
	assert.ok(goCode.includes('switch (x + 1) % 2 {'), `depend on((x + 1) mod 2) must emit switch:\n${goCode}`);
	// x=1 -> 10 + 1 + 2 + 4 + 16 = 33
	verifyGoProgram('v110-o241-o240-x1', goCode, '33', '1\n');
	// x=2 -> 20 + 1 + 2 + 8 + 32 = 63
	verifyGoProgram('v110-o241-o240-x2', goCode, '63', '2\n');

	// Actual inline block `depend on x end` and `depend on x 1 : output(1) end` must still be flagged
	for (const bad of [
		'program P\nkamus\n    x : integer\nalgoritma\n    depend on x end\nendprogram',
		'program P\nkamus\n    x : integer\nalgoritma\n    depend on x 1 : output(1) end\nendprogram',
	]) {
		assert.ok(
			analyzeTeluDocument(bad, 'strict').some((i) => i.code === 'inline-block'),
			`Inline depend on block must still be flagged: ${bad}`
		);
	}
});

runTest('v1.1.0 audit #55-58 (O2-42): linter catches duplicate case labels across branches, multi-value commas, and constants', () => {
	const dupCases = [
		{
			name: 'duplicate integer branch',
			doc: 'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1 : output(1)\n        1 : output(2)\n    end\nendprogram',
		},
		{
			name: 'duplicate across multi-value comma',
			doc: 'program P\nkamus\n    x : integer\nalgoritma\n    x <- 2\n    depend on x\n        1, 2 : output(1)\n        2, 3 : output(2)\n    end\nendprogram',
		},
		{
			name: 'duplicate on same line',
			doc: 'program P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        1, (1) : output(1)\n    end\nendprogram',
		},
		{
			name: 'duplicate string literal',
			doc: 'program P\nkamus\n    s : string\nalgoritma\n    s <- "a"\n    depend on s\n        "a" : output(1)\n        "a" : output(2)\n    end\nendprogram',
		},
		{
			name: 'duplicate char literal',
			doc: 'program P\nkamus\n    c : char\nalgoritma\n    c <- \'A\'\n    depend on c\n        \'A\' : output(1)\n        \'A\' : output(2)\n    end\nendprogram',
		},
		{
			name: 'duplicate via constant value',
			doc: 'constant SATU : integer = 1\nprogram P\nkamus\n    x : integer\nalgoritma\n    x <- 1\n    depend on x\n        SATU : output(1)\n        1 : output(2)\n    end\nendprogram',
		},
		{
			name: 'duplicate via constant arithmetic expression',
			doc: 'constant SATU : integer = 1\nprogram P\nkamus\n    x : integer\nalgoritma\n    x <- 2\n    depend on x\n        SATU + 1 : output(1)\n        2 : output(2)\n    end\nendprogram',
		},
	];

	for (const tc of dupCases) {
		for (const mode of ['strict', 'relaxed'] as const) {
			const issues = analyzeTeluDocument(tc.doc, mode);
			assert.ok(
				issues.some((i) => i.code === 'duplicate-case-label' && i.severity === 'error'),
				`[${mode}] ${tc.name} must flag duplicate-case-label, got: ${JSON.stringify(issues)}`
			);
		}
	}

	// Nested depend on with same case value `1`, case-sensitive `"a"` vs `"A"`, and shadowed global constant must remain valid
	const validDistinct = [
		'constant SATU : integer = 1',
		'function f() -> integer',
		'kamus',
		'    constant SATU : integer = 2',
		'algoritma',
		'    return SATU',
		'endfunction',
		'program P',
		'kamus',
		'    x, y, SATU : integer',
		'    s : string',
		'algoritma',
		'    x <- 1',
		'    y <- 1',
		'    SATU <- 9',
		'    s <- "A"',
		'    depend on x',
		'        SATU : output(0)',
		'        1 :',
		'            depend on y',
		'                1 : output(1)',
		'            end',
		'        2 : output(2)',
		'    end',
		'    depend on s',
		'        "a" : output(1)',
		'        "A" : output(2)',
		'    end',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(validDistinct, 'strict'), []);
});

runTest('v1.1.0 audit #55-58 (O2-43): hover suppressed in variable declarations, comments (single & multiline), and strings', () => {
	const doc = [
		'type Ukuran : integer',
		'type End <',
		'    default : Ukuran',
		'    otherwise : Ukuran',
		'>',
		'program UjiHoverCtx',
		'kamus',
		'    default : Ukuran',
		'    otherwise : Ukuran',
		'    end : End',
		'    endcase : integer',
		'    s : string',
		'algoritma',
		'    // depend on x otherwise : end endcase if',
		'    { depend on x',
		'      otherwise : end endcase }',
		'    /* depend on x default : end */',
		'    s <- "depend on x otherwise : end endcase"',
		'    depend on(default)',
		'        1 : output("if then end")',
		'        otherwise : output(0)',
		'    end',
		'    depend on end.default',
		'        default : output(default)',
		'    endcase',
		'endprogram',
	].join('\n');

	// Suppressed on type/struct/kamus variable names & custom type `End`
	assert.equal(extractHoverTokenAtPosition(doc, 1, 6), undefined, 'struct name End must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 2, 6), undefined, 'struct field default must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 3, 6), undefined, 'struct field otherwise must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 7, 6), undefined, 'kamus default : Ukuran must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 8, 6), undefined, 'kamus otherwise : Ukuran must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 9, 5), undefined, 'kamus end : End (var) must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 9, 11), undefined, 'kamus end : End (type) must not trigger end hover');
	assert.equal(extractHoverTokenAtPosition(doc, 10, 6), undefined, 'kamus endcase : integer must not trigger hover');
	// Hovering `integer` after `:` in kamus still works!
	assert.equal(extractHoverTokenAtPosition(doc, 10, 16)?.token, 'integer');

	// Suppressed inside single-line //, multiline { ... }, /* ... */, and string literals
	assert.equal(extractHoverTokenAtPosition(doc, 13, 10), undefined, '// comment depend on must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 14, 10), undefined, '{ comment depend on must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 15, 10), undefined, 'multiline { comment otherwise must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 16, 10), undefined, '/* comment depend on must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 17, 13), undefined, 'string literal depend on must not trigger hover');
	assert.equal(extractHoverTokenAtPosition(doc, 19, 21), undefined, 'string literal if must not trigger hover');

	// Still works on real depend on / otherwise / default / end / endcase in algoritma, while suppressing variable uses!
	assert.equal(extractHoverTokenAtPosition(doc, 18, 6)?.token, 'depend on', 'real depend on(default) must hover');
	assert.equal(extractHoverTokenAtPosition(doc, 18, 16), undefined, 'variable default inside depend on(default) must not hover');
	assert.equal(extractHoverTokenAtPosition(doc, 20, 10)?.token, 'otherwise', 'real otherwise : must hover');
	assert.equal(extractHoverTokenAtPosition(doc, 21, 5)?.token, 'end', 'real closing end must hover');
	assert.equal(extractHoverTokenAtPosition(doc, 22, 16), undefined, 'variable end in depend on end.default must not hover');
	assert.equal(extractHoverTokenAtPosition(doc, 22, 20), undefined, 'field default in depend on end.default must not hover');
	assert.equal(extractHoverTokenAtPosition(doc, 23, 10)?.token, 'default', 'real default : case label must hover');
	assert.equal(extractHoverTokenAtPosition(doc, 23, 27), undefined, 'variable default inside output(default) after default : must not hover');
	assert.equal(extractHoverTokenAtPosition(doc, 24, 6)?.token, 'endcase', 'real closing endcase must hover');
});

runTest('v1.1.0 audit #55-58 (O1-09): OnTypeFormattingEditProvider indents actions, next labels, nested blocks, end/endcase, and keeps vars/comments/strings safe', () => {
	const tab = '    ';
	const applyEdits = (lines: string[], lineIdx: number, ch: string): string[] => {
		const out = [...lines];
		const edits = computeOnTypeIndentEdits(out, lineIdx, ch, tab);
		for (const e of edits) {
			out[e.line] = e.newIndent + out[e.line].slice(e.oldIndentLen);
		}
		return out;
	};

	// 1. Multiline first action, second action (countering indentNextLinePattern snap-back), and next label on `:`
	let lines = [
		'program UjiIndent',
		'kamus',
		'    x, y, end, endValue : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'        ', // simulated Enter after `1 :`
	];
	lines = applyEdits(lines, 6, '\n');
	assert.equal(lines[6], '            ', 'Action 1 after `1 :` must indent to level 3 (12 spaces)');

	// Action 2 after Action 1 (even if VS Code snapped back to 8 spaces)
	lines[6] = '            y <- 1';
	lines.push('        ');
	lines = applyEdits(lines, 7, '\n');
	assert.equal(lines[7], '            ', 'Action 2 after Action 1 must stay at level 3 (12 spaces)');

	// Variable `end <- 10` and `endValue <- 5` inside branch must NOT dedent!
	lines[7] = '            end <- 10';
	lines.push('            ');
	lines = applyEdits(lines, 8, '\n');
	assert.equal(lines[7], '            end <- 10', 'Assignment to variable `end` must not dedent');
	assert.equal(lines[8], '            ', 'Line after `end <- 10` must stay at action indent');

	lines[8] = '            endValue <- 5';
	lines.push('            ');
	lines = applyEdits(lines, 9, '\n');
	assert.equal(lines[8], '            endValue <- 5', 'Assignment to `endValue` must not dedent');
	assert.equal(lines[9], '            ', 'Line after `endValue <- 5` must stay at action indent');

	// Comment & string containing `:` must NOT dedent on `:`!
	lines[9] = '            // catatan:';
	assert.deepEqual(computeOnTypeIndentEdits(lines, 9, ':', tab), [], 'Comment ending with : must not trigger dedent');
	lines[9] = '            output("label:")';
	assert.deepEqual(computeOnTypeIndentEdits(lines, 9, ':', tab), [], 'String containing : must not trigger dedent');

	// Typing `:` on next label `2 :` (and char/string label `'A' :` / `otherwise :`) dedents from 12 -> 8 spaces
	lines[9] = '            2 :';
	lines = applyEdits(lines, 9, ':');
	assert.equal(lines[9], '        2 :', 'Next case label `2 :` must dedent to level 2 (8 spaces)');

	lines[9] = "            'A' :";
	lines = applyEdits(lines, 9, ':');
	assert.equal(lines[9], "        'A' :", "Char case label `'A' :` must dedent to level 2 (8 spaces)");

	lines[9] = '            otherwise :';
	lines = applyEdits(lines, 9, ':');
	assert.equal(lines[9], '        otherwise :', '`otherwise :` must dedent to level 2 (8 spaces)');

	// Nested `if` + nested `depend on` inside branch, then closing inner `end` and outer `end` / `endcase`
	let nested = [
		'program UjiNestedIndent',
		'kamus',
		'    x, y : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'            if y > 0 then',
		'                output(1)',
		'                endif',
		'                ', // Enter after `endif`
	];
	nested = applyEdits(nested, 9, '\n');
	assert.equal(nested[8], '            endif', 'Nested endif must align with if (12 spaces)');
	assert.equal(nested[9], '            ', 'Line after nested endif returns to case body (12 spaces)');

	nested[9] = '            depend on y';
	nested.push('            '); // Enter after inner `depend on y`
	nested = applyEdits(nested, 10, '\n');
	assert.equal(nested[10], '                ', 'Inner depend on label starts at 16 spaces');

	nested[10] = '                10 :';
	nested.push('                '); // Enter after inner `10 :`
	nested = applyEdits(nested, 11, '\n');
	assert.equal(nested[11], '                    ', 'Inner case body starts at 20 spaces');

	nested[11] = '                    output(10)';
	nested.push('                    end'); // Inner `end` typed at 20 spaces
	nested.push('                    '); // Enter after inner `end`
	nested = applyEdits(nested, 13, '\n');
	assert.equal(nested[12], '            end', 'Inner `end` aligns with inner `depend on y` (12 spaces)');
	assert.equal(nested[13], '            ', 'Line after inner `end` aligns with outer case body (12 spaces)');

	nested[13] = '            end'; // Outer `end` typed at 12 spaces
	nested.push('            '); // Enter after outer `end`
	nested = applyEdits(nested, 14, '\n');
	assert.equal(nested[13], '    end', 'Outer `end` aligns with outer `depend on x` (4 spaces)');
	assert.equal(nested[14], '    ', 'Line after outer `end` aligns with `depend on x` (4 spaces)');

	// Outer `endcase` typed at 8 spaces (after VS Code single-level decreaseIndentPattern) snaps all the way to 4 spaces!
	nested[13] = '        endcase';
	nested[14] = '        ';
	nested = applyEdits(nested, 14, '\n');
	assert.equal(nested[13], '    endcase', 'Outer `endcase` aligns with outer `depend on x` (4 spaces)');
	assert.equal(nested[14], '    ', 'Line after outer `endcase` aligns with `depend on x` (4 spaces)');

	// Inline branch `1 : output(1)` followed by Enter lands at caseLabelIndent (8 spaces) ready for `2 :`
	let inlineCase = [
		'program UjiInline',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'        1 : output(1)',
		'            ',
	];
	inlineCase = applyEdits(inlineCase, 6, '\n');
	assert.equal(inlineCase[6], '        ', 'Line after inline case `1 : output(1)` aligns at label indent (8 spaces)');

	// Outside depend on (e.g. kamus `default : Ukuran` or normal `if`), formatter emits 0 edits
	const outsideLines = [
		'program UjiKamus',
		'kamus',
		'    default : Ukuran',
		'algoritma',
		'    if x > 0 then',
		'        output(1)',
	];
	assert.deepEqual(computeOnTypeIndentEdits(outsideLines, 2, ':', tab), [], 'kamus `default : Ukuran` must emit 0 edits');
	assert.deepEqual(computeOnTypeIndentEdits(outsideLines, 5, '\n', tab), [], 'Normal code outside depend on must emit 0 edits');

	// `depend on(x)`, `depend on end`, `depend on data.end`, and `depend on x // end` all open indent cleanly
	for (const header of ['    depend on(x)', '    depend on end', '    depend on data.end', '    depend on x // end']) {
		const hdrLines = ['program P', 'kamus', '    x, end : integer', 'algoritma', header, '    '];
		const res = applyEdits(hdrLines, 5, '\n');
		assert.equal(res[5], '        ', `Enter after '${header.trim()}' must indent to 8 spaces`);
	}

	// Typing `:` inside a string after an already-typed case label must NOT trigger dedent when cursorCol is past case colon
	const colonInsideStrLines = [
		'program P',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'            1 : output("a:',
	];
	assert.deepEqual(
		computeOnTypeIndentEdits(colonInsideStrLines, 5, ':', tab, colonInsideStrLines[5].length),
		[],
		'Typing `:` inside a string on an existing case line must emit 0 edits'
	);

	// Guard: extension must NEVER mutate user's `editor.formatOnType` setting, and OnTypeFormattingProvider disables itself in Exam Mode
	const repoRoot = path.resolve(__dirname, '..', '..');
	const extSrc = fs.readFileSync(path.join(repoRoot, 'src', 'extension.ts'), 'utf8');
	assert.ok(!extSrc.includes('formatOnType'), 'extension.ts must never mutate editor.formatOnType');
	const fmtSrc = fs.readFileSync(
		path.join(repoRoot, 'src', 'providers', 'onTypeFormattingProvider.ts'),
		'utf8'
	);
	assert.ok(
		fmtSrc.includes("getStudyMode(document.uri) === 'exam'"),
		'TeluOnTypeFormattingProvider must return [] in Exam Mode'
	);
});

runTest('v1.1.0 audit re-check (O2-42): duplicate case labels caught for constant power (2 ^ 3 vs 8), char escapes (\'A\' vs \'\\x41\'/\'\\u0041\'/\'\\101\'/char(65)), and string escapes in Strict & Relaxed', () => {
	const dupCases = [
		{
			name: 'constant N = 2 ^ 3 vs 8',
			doc: 'constant N : integer = 2 ^ 3\nprogram P\nkamus\n    x : integer\nalgoritma\n    x <- 8\n    depend on x\n        N : output(1)\n        8 : output(2)\n    end\nendprogram',
		},
		{
			name: 'direct power expression 2 ^ 3 vs 8',
			doc: 'program P\nkamus\n    x : integer\nalgoritma\n    x <- 8\n    depend on x\n        2 ^ 3 : output(1)\n        8 : output(2)\n    end\nendprogram',
		},
		{
			name: 'char literal \'A\' vs \'\\x41\'',
			doc: "program P\nkamus\n    c : char\nalgoritma\n    c <- 'A'\n    depend on c\n        'A' : output(1)\n        '\\x41' : output(2)\n    end\nendprogram",
		},
		{
			name: 'char literal \'A\' vs \'\\u0041\' and \'\\101\'',
			doc: "program P\nkamus\n    c : char\nalgoritma\n    c <- 'A'\n    depend on c\n        '\\u0041' : output(1)\n        '\\101' : output(2)\n    end\nendprogram",
		},
		{
			name: 'char literal \'A\' vs char(65)',
			doc: "program P\nkamus\n    c : char\nalgoritma\n    c <- 'A'\n    depend on c\n        'A' : output(1)\n        char(65) : output(2)\n    end\nendprogram",
		},
		{
			name: 'char escape \'\\n\' vs \'\\x0a\'',
			doc: "program P\nkamus\n    c : char\nalgoritma\n    c <- '\\n'\n    depend on c\n        '\\n' : output(1)\n        '\\x0a' : output(2)\n    end\nendprogram",
		},
		{
			name: 'string literal "A" vs "\\x41"',
			doc: 'program P\nkamus\n    s : string\nalgoritma\n    s <- "A"\n    depend on s\n        "A" : output(1)\n        "\\x41" : output(2)\n    end\nendprogram',
		},
		{
			name: 'string constant S = "\\x41" vs "A"',
			doc: 'constant S : string = "\\x41"\nprogram P\nkamus\n    s : string\nalgoritma\n    s <- "A"\n    depend on s\n        S : output(1)\n        "A" : output(2)\n    end\nendprogram',
		},
	];

	for (const tc of dupCases) {
		for (const mode of ['strict', 'relaxed'] as const) {
			const issues = analyzeTeluDocument(tc.doc, mode);
			assert.ok(
				issues.some((i) => i.code === 'duplicate-case-label' && i.severity === 'error'),
				`[${mode}] ${tc.name} must emit duplicate-case-label error, got: ${JSON.stringify(issues)}`
			);
		}
	}

	// Distinct power/escape values remain valid and compile cleanly in Go
	const validSrc = [
		'constant N : integer = 2 ^ 3',
		'program UjiO242Valid',
		'kamus',
		'    x : integer',
		'    c : char',
		'algoritma',
		'    x <- 8',
		"    c <- 'A'",
		'    depend on x',
		'        N : output(1)',
		'        9 : output(2)',
		'    end',
		'    depend on c',
		"        '\\x41' : output(3)",
		"        '\\x42' : output(4)",
		'    end',
		'endprogram',
	].join('\n');
	assert.deepEqual(analyzeTeluDocument(validSrc, 'strict'), []);
	verifyGoProgram('v110-o242-valid-pow-escape', convertPseudocodeToGo(validSrc), '1\n3');
});

runTest('v1.1.0 audit re-check (O1-09 & O2-43): literal header `depend on "A"` / `depend on \'A\'` keeps formatter indent & hover context', () => {
	const tab = '    ';
	const applyEdits = (lines: string[], lineIdx: number, ch: string): string[] => {
		const out = [...lines];
		const edits = computeOnTypeIndentEdits(out, lineIdx, ch, tab);
		for (const e of edits) {
			out[e.line] = e.newIndent + out[e.line].slice(e.oldIndentLen);
		}
		return out;
	};

	// Formatter: Enter after `depend on "A"`, `depend on 'A'`, `depend on("A")`, `depend on "end"`, `depend on "a:b"`
	for (const hdr of [
		'    depend on "A"',
		"    depend on 'A'",
		'    depend on("A")',
		'    depend on "end"',
		'    depend on "a:b"',
	]) {
		let lines = ['program UjiLitHdr', 'kamus', 'algoritma', hdr, '    '];
		lines = applyEdits(lines, 4, '\n');
		assert.equal(lines[4], '        ', `Enter after '${hdr.trim()}' must indent branch label to 8 spaces`);

		lines[4] = '        "A" :';
		lines.push('        ');
		lines = applyEdits(lines, 5, '\n');
		assert.equal(lines[5], '            ', `Enter after case label under '${hdr.trim()}' must indent action to 12 spaces`);

		lines[5] = '            output(1)';
		lines.push('            otherwise :');
		lines = applyEdits(lines, 6, ':');
		assert.equal(lines[6], '        otherwise :', `otherwise : under '${hdr.trim()}' must snap to 8 spaces`);

		lines.push('            end');
		lines.push('            ');
		lines = applyEdits(lines, 8, '\n');
		assert.equal(lines[7], '    end', `end under '${hdr.trim()}' must align to 4 spaces`);
		assert.equal(lines[8], '    ', `Line after end under '${hdr.trim()}' must align to 4 spaces`);
	}

	// Inline-closed literal header `depend on "A" end` must still be rejected by linter and NOT open formatter block
	const inlineLitBad = 'program P\nkamus\nalgoritma\n    depend on "A" end\nendprogram';
	assert.ok(
		analyzeTeluDocument(inlineLitBad, 'strict').some((i) => i.code === 'inline-block'),
		'depend on "A" end must still flag inline-block'
	);

	// Hover + Linter + Go build/run on `depend on "A"` and `depend on 'A'`
	const litDoc = [
		'program UjiLitSwitch',
		'kamus',
		'algoritma',
		'    depend on "A"',
		'        "A" :',
		'            output(10)',
		'        otherwise :',
		'            output(20)',
		'    end',
		"    depend on 'A'",
		"        'A' : output(30)",
		'        default : output(40)',
		'    endcase',
		'endprogram',
	].join('\n');

	assert.deepEqual(analyzeTeluDocument(litDoc, 'strict'), []);
	verifyGoProgram('v110-depend-on-literal-header', convertPseudocodeToGo(litDoc), '10\n30');

	// Hover on `depend on`, `otherwise`, `end` under `depend on "A"` and `depend on`, `default`, `endcase` under `depend on 'A'`
	assert.equal(extractHoverTokenAtPosition(litDoc, 3, 6)?.token, 'depend on', 'depend on "A" header must hover');
	assert.equal(extractHoverTokenAtPosition(litDoc, 3, 15), undefined, 'string "A" in depend on "A" must not hover');
	assert.equal(extractHoverTokenAtPosition(litDoc, 6, 10)?.token, 'otherwise', 'otherwise inside depend on "A" must hover');
	assert.equal(extractHoverTokenAtPosition(litDoc, 8, 5)?.token, 'end', 'end closing depend on "A" must hover');
	assert.equal(extractHoverTokenAtPosition(litDoc, 9, 6)?.token, 'depend on', "depend on 'A' header must hover");
	assert.equal(extractHoverTokenAtPosition(litDoc, 11, 10)?.token, 'default', "default inside depend on 'A' must hover");
	assert.equal(extractHoverTokenAtPosition(litDoc, 12, 6)?.token, 'endcase', "endcase closing depend on 'A' must hover");
});

runTest('v1.1.0 audit re-check 2 (O1-09 & O2-46): outer while/repeat/for/if closers & else align after depend on ... end, and Enter inside { } / /* */ preserves comment alignment', () => {
	const tab = '    ';
	const applyEdits = (lines: string[], lineIdx: number, ch: string): string[] => {
		const out = [...lines];
		const edits = computeOnTypeIndentEdits(out, lineIdx, ch, tab);
		for (const e of edits) {
			out[e.line] = e.newIndent + out[e.line].slice(e.oldIndentLen);
		}
		return out;
	};

	// 1. `depend on ... end` inside `while`, `repeat`, `for`, and `if` -> outer closer aligns to level 1 (4 spaces)
	const outerBlocks: { open: string; close: string }[] = [
		{ open: '    while i < n do', close: 'endwhile' },
		{ open: '    repeat', close: 'until i >= n' },
		{ open: '    for i <- 1 to n do', close: 'endfor' },
		{ open: '    if ok then', close: 'endif' },
	];
	for (const blk of outerBlocks) {
		let lines = [
			'program UjiOuter',
			'kamus',
			'    i, n, x : integer',
			'    ok : boolean',
			'algoritma',
			blk.open,
			'        depend on x',
			'            1 :',
			'                output(1)',
			'                end',
			'                ',
		];
		lines = applyEdits(lines, 10, '\n');
		assert.equal(lines[9], '        end', `[${blk.close}] inner end aligns to 8 spaces`);
		assert.equal(lines[10], '        ', `[${blk.close}] line after inner end aligns to 8 spaces`);

		// User types outer closer at 8 spaces and presses Enter -> must snap to 4 spaces (NOT stay at 8!)
		lines[10] = `        ${blk.close}`;
		lines.push('        ');
		lines = applyEdits(lines, 11, '\n');
		assert.equal(lines[10], `    ${blk.close}`, `Outer '${blk.close}' after depend on ... end must align to 4 spaces`);
		assert.equal(lines[11], '    ', `Line after outer '${blk.close}' must align to 4 spaces`);
	}

	// 2. `if ... depend on ... end ... else if ... else ... endif` + double-nested `if` -> `while` -> `depend on ... end`
	let ifElseLines = [
		'program UjiIfElse',
		'kamus',
		'    a, b : boolean',
		'    x : integer',
		'algoritma',
		'    if a then',
		'        while b do',
		'            depend on x',
		'                1 :',
		'                    output(1)',
		'            end',
		'            endwhile',
		'            ',
	];
	ifElseLines = applyEdits(ifElseLines, 12, '\n');
	assert.equal(ifElseLines[11], '        endwhile', 'Double-nested endwhile snaps from 12 -> 8 spaces');
	assert.equal(ifElseLines[12], '        ', 'Line after endwhile aligns to outer if body (8 spaces)');

	ifElseLines[12] = '        else if b then';
	ifElseLines.push('        ');
	ifElseLines = applyEdits(ifElseLines, 13, '\n');
	assert.equal(ifElseLines[12], '    else if b then', 'Outer else if after depend on ... end snaps from 8 -> 4 spaces');
	assert.equal(ifElseLines[13], '        ', 'Body after outer else if aligns to 8 spaces');

	ifElseLines[13] = '        output(2)';
	ifElseLines.push('        else');
	ifElseLines.push('        ');
	ifElseLines = applyEdits(ifElseLines, 15, '\n');
	assert.equal(ifElseLines[14], '    else', 'Outer else after depend on ... end snaps from 8 -> 4 spaces');
	assert.equal(ifElseLines[15], '        ', 'Body after outer else aligns to 8 spaces');

	ifElseLines[15] = '        output(3)';
	ifElseLines.push('        endif');
	ifElseLines.push('        ');
	ifElseLines = applyEdits(ifElseLines, 17, '\n');
	assert.equal(ifElseLines[16], '    endif', 'Outer endif after depend on ... end snaps from 8 -> 4 spaces');
	assert.equal(ifElseLines[17], '    ', 'Line after outer endif aligns to 4 spaces');

	// 3. O2-46: Enter inside `{ ... }` and `/* ... */` comments in `depend on` must emit 0 edits (preserve comment alignment)
	const curlyCommentInside = [
		'program UjiKomentar',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'            { baris pertama komentar',
		'              ', // 14 spaces aligned under text after `{ `
	];
	assert.deepEqual(
		computeOnTypeIndentEdits(curlyCommentInside, 7, '\n', tab),
		[],
		'Enter inside open `{ ... }` comment in depend on must emit 0 edits'
	);

	// Auto-closed `{` split across Enter: `            {` + `            }`
	const curlySplit = [...curlyCommentInside.slice(0, 6), '            {', '            }'];
	assert.deepEqual(
		computeOnTypeIndentEdits(curlySplit, 7, '\n', tab),
		[],
		'Enter splitting `{}` in depend on must emit 0 edits'
	);

	// Multiline `/* ... */` with `*` alignment inside depend on
	const blockCommentInside = [
		'program UjiKomentarBlock',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'            /*',
		'             * baris pertama',
		'             * ', // 13 spaces + `* `
	];
	assert.deepEqual(
		computeOnTypeIndentEdits(blockCommentInside, 7, '\n', tab),
		[],
		'Enter right after `/*` in depend on must emit 0 edits'
	);
	assert.deepEqual(
		computeOnTypeIndentEdits(blockCommentInside, 8, '\n', tab),
		[],
		'Enter inside `/* ... */` in depend on must emit 0 edits'
	);

	// After closing `}` or `*/`, Enter leaves the comment closer line untouched and indents the new code line to caseBodyIndent (12 spaces)
	let afterCurlyClose = [
		'program UjiSetelahKomentar',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'            { baris 1',
		'              baris 2 }',
		'              ',
	];
	afterCurlyClose = applyEdits(afterCurlyClose, 8, '\n');
	assert.equal(afterCurlyClose[7], '              baris 2 }', 'Closing `}` line must keep its comment alignment');
	assert.equal(afterCurlyClose[8], '            ', 'New code line after closing `}` returns to case body indent (12 spaces)');

	let afterBlockClose = [
		'program UjiSetelahBlock',
		'kamus',
		'    x : integer',
		'algoritma',
		'    depend on x',
		'        1 :',
		'            /*',
		'             * baris 1',
		'             */',
		'             ',
	];
	afterBlockClose = applyEdits(afterBlockClose, 9, '\n');
	assert.equal(afterBlockClose[8], '             */', 'Closing `*/` line must keep its comment alignment');
	assert.equal(afterBlockClose[9], '            ', 'New code line after closing `*/` returns to case body indent (12 spaces)');
});

runTest('O2-48: Enter aligns unit closers after a depend on block', () => {
	const units = [
		{ header: 'program Uji', closer: 'endprogram', action: 'output(1)', indent: '', step: '    ' },
		{ header: 'procedure Uji()', closer: 'endprocedure', action: 'output(1)', indent: '', step: '    ' },
		{ header: 'function Uji() -> integer', closer: 'ENDFUNCTION', action: 'return 1', indent: '\t', step: '\t' },
	];
	for (const { header, closer, action, indent, step } of units) {
		const bodyIndent = indent + step;
		const lines = [
			indent + header,
			indent + 'kamus',
			indent + 'algoritma',
			bodyIndent + 'depend on 1',
			bodyIndent + step + `1 : ${action}`,
			bodyIndent + 'end',
			bodyIndent + closer + ' // penutup',
			bodyIndent,
		];
		assert.deepEqual(
			computeOnTypeIndentEdits(lines, 7, '\n', step),
			[
				{ line: 6, oldIndentLen: bodyIndent.length, newIndent: indent },
				{ line: 7, oldIndentLen: bodyIndent.length, newIndent: indent },
			],
			`${closer} and the next line must align with the unit header`
		);
	}

	const nextUnit = [
		'program P',
		'algoritma',
		'    depend on 1',
		'        1 : output(1)',
		'    endcase',
		'endprogram',
		'procedure Q()',
		'algoritma',
		'    output(1)',
		'    endprocedure',
		'    ',
	];
	assert.deepEqual(computeOnTypeIndentEdits(nextUnit, 10, '\n', '    '), []);
});

console.log('\nAll Tel-U Pseudocode tests passed!');
