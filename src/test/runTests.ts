import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { convertPseudocodeToGo, convertTeluTypeToGo } from '../converter/goConverter';
import { analyzeTeluDocument } from '../providers/diagnosticsAnalyzer';
import { findSyntaxEntry, mapBasicTypeToGo, mapExpressionOperatorsToGo } from '../rules/teluSyntax';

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
	assert.ok(codes.has('assignment-operator'), 'should flag = instead of <-');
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
		'    x : integer',
		'algoritma',
		'    x <- 1',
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
		'    x : integer',
		'algoritma',
		'    x <- 0',
		'    output(f())',
		'endprogram',
	].join('\n');

	const commentedFuncSlash = commentedFuncCurly
		.replace('{ contoh dokumentasi:', '/* contoh dokumentasi:')
		.replace('}', '*/');

	for (const src of [commentedFuncCurly, commentedFuncSlash]) {
		const go = convertPseudocodeToGo(src);
		assert.ok(
			go.includes('fmt.Println(f())') && !go.includes('string(f())'),
			`multiline comment must NOT override function return type, got:\n${go}`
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
});

runTest('converter: converts 02_percabangan_perulangan.alg cleanly', () => {
	const src = fs.readFileSync(path.join(examplesDir, '02_percabangan_perulangan.alg'), 'utf8');
	const go = convertPseudocodeToGo(src);
	assert.ok(go.includes('for i = 1; i <= n; i++ {'));
	assert.ok(go.includes('if x % 2 == 0 && x > 0 {'));
	assert.ok(go.includes('} else if x < 0 {'));
	assert.ok(go.includes('for jumlahGenap > 0 {'));
	assert.ok(go.includes('if n > 0 {\n\t\t\tbreak'));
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
});

console.log('\nAll Tel-U Pseudocode tests passed!');
