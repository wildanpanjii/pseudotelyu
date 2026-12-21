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
	assert.equal(convertTeluTypeToGo('array [1..10] of real'), '[10]float64');
	assert.equal(convertTeluTypeToGo('array [0..6] of string'), '[7]string');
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
