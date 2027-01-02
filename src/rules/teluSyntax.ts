export type SyntaxCategory =
	| 'structure'
	| 'type'
	| 'control'
	| 'subprogram'
	| 'io'
	| 'operator'
	| 'literal';

export interface SyntaxEntry {
	/** Primary keyword or operator in Tel-U algorithmic notation */
	readonly keyword: string;
	/** Semantic category for completion icons and grouping */
	readonly category: SyntaxCategory;
	/** Accepted aliases in Relaxed mode or slide variations */
	readonly aliases?: readonly string[];
	/** Canonical Tel-U syntax pattern */
	readonly teluSyntax: string;
	/** Equivalent Go (Golang) syntax */
	readonly goEquivalent: string;
	/** Concise Indonesian explanation for Hover & Completion docs */
	readonly description: string;
	/** Short pseudocode example */
	readonly examplePseudo?: string;
	/** Short Go equivalent example */
	readonly exampleGo?: string;
	/** Completion snippet body (VS Code SnippetString format) */
	readonly snippet?: string;
}

export interface BlockPair {
	readonly open: string;
	readonly close: string;
	readonly closeAliases?: readonly string[];
	readonly strictOnly?: boolean;
	readonly label: string;
}

export const BASIC_TYPES: readonly SyntaxEntry[] = [
	{
		keyword: 'integer',
		category: 'type',
		teluSyntax: '<nama> : integer',
		goEquivalent: 'int',
		description: 'Tipe data bilangan bulat.',
		examplePseudo: 'umur : integer',
		exampleGo: 'var umur int',
	},
	{
		keyword: 'real',
		category: 'type',
		teluSyntax: '<nama> : real',
		goEquivalent: 'float64',
		description: 'Tipe data bilangan riil (desimal / floating point).',
		examplePseudo: 'ipk : real',
		exampleGo: 'var ipk float64',
	},
	{
		keyword: 'char',
		category: 'type',
		aliases: ['karakter'],
		teluSyntax: '<nama> : char',
		goEquivalent: 'rune (atau byte)',
		description: "Tipe data karakter tunggal dengan kutip tunggal (misal `'a'`).",
		examplePseudo: 'huruf : char',
		exampleGo: 'var huruf rune',
	},
	{
		keyword: 'string',
		category: 'type',
		teluSyntax: '<nama> : string',
		goEquivalent: 'string',
		description: 'Tipe data teks dengan kutip ganda (misal `"Tel-U"`). Panjang teks memakai `len(s)`.',
		examplePseudo: 'nama : string',
		exampleGo: 'var nama string',
	},
	{
		keyword: 'boolean',
		category: 'type',
		aliases: ['Boolean', 'logikal'],
		teluSyntax: '<nama> : boolean',
		goEquivalent: 'bool',
		description: 'Tipe data logika bernilai `true` atau `false`.',
		examplePseudo: 'lulus : boolean',
		exampleGo: 'var lulus bool',
	},
];

export const STRUCTURE_KEYWORDS: readonly SyntaxEntry[] = [
	{
		keyword: 'program',
		category: 'structure',
		teluSyntax: 'program <NamaProgram>',
		goEquivalent: 'package main + func main()',
		description: 'Header program utama notasi algoritmik Tel-U. Nama program berupa satu token tanpa spasi.',
		examplePseudo: 'program HitungLuas\nkamus\n    r : integer\nalgoritma\n    input(r)\nendprogram',
		exampleGo: 'package main\n\nimport "fmt"\n\nfunc main() {\n    var r int\n    fmt.Scan(&r)\n}',
	},
	{
		keyword: 'kamus',
		category: 'structure',
		teluSyntax: 'kamus',
		goEquivalent: 'var / const / type declarations',
		description: 'Bagian deklarasi konstanta, tipe bentukan, variabel, dan forward subprogram sebelum blok `algoritma`.',
		examplePseudo: 'kamus\n    x, y : integer',
		exampleGo: 'var x, y int',
	},
	{
		keyword: 'algoritma',
		category: 'structure',
		teluSyntax: 'algoritma',
		goEquivalent: 'body func main() / subprogram',
		description: 'Bagian berisi kumpulan instruksi yang dieksekusi oleh program atau subprogram.',
	},
	{
		keyword: 'endprogram',
		category: 'structure',
		teluSyntax: 'endprogram',
		goEquivalent: '} (penutup func main)',
		description: 'Penutup blok program utama. Wajib ditulis pada Strict Mode.',
	},
	{
		keyword: 'constant',
		category: 'structure',
		aliases: ['const'],
		teluSyntax: 'constant <NAMA> : <tipe> = <nilai>',
		goEquivalent: 'const <NAMA> <tipe> = <nilai>',
		description: 'Deklarasi konstanta bernilai tetap di dalam blok `kamus`.',
		examplePseudo: 'constant NMAX : integer = 2021',
		exampleGo: 'const NMAX int = 2021',
		snippet: 'constant ${1:NMAX} : ${2|integer,real,string,boolean,char|} = ${3:100}',
	},
	{
		keyword: 'type',
		category: 'structure',
		teluSyntax: 'type <Nama> < field : tipe > | type <Alias> : <tipe>',
		goEquivalent: 'type <Nama> struct { ... } | type <Alias> <tipe>',
		description: 'Deklarasi tipe bentukan (struct/record), type alias, atau tipe array.',
		examplePseudo: 'type Mhs <\n    nama : string\n    nim : integer\n>',
		exampleGo: 'type Mhs struct {\n    nama string\n    nim  int\n}',
	},
	{
		keyword: 'array',
		category: 'structure',
		teluSyntax: 'array [<awal>..<akhir>] of <tipe>',
		goEquivalent: '[<ukuran>]<tipe>',
		description: 'Tipe larik berdimensi tetap (mendukung indeks 0-based `[0..NMAX-1]` maupun 1-based `[1..N]`; di Go selalu 0-based).',
		examplePseudo: 'type tabInt : array [0..NMAX-1] of integer',
		exampleGo: 'type tabInt [NMAX]int',
		snippet: 'array [${1:0}..${2:NMAX-1}] of ${3|integer,real,string,boolean,char|}',
	},
	{
		keyword: 'of',
		category: 'structure',
		teluSyntax: 'array [<batas>] of <tipe>',
		goEquivalent: '[<ukuran>]<tipe>',
		description: 'Kata hubung penentu tipe elemen pada deklarasi `array`.',
	},
];

export const CONTROL_FLOW_KEYWORDS: readonly SyntaxEntry[] = [
	{
		keyword: 'if',
		category: 'control',
		teluSyntax: 'if <kondisi> then ... else ... endif',
		goEquivalent: 'if <kondisi> { ... } else { ... }',
		description: 'Struktur percabangan bersyarat. Wajib ditutup dengan `endif`.',
		examplePseudo: 'if x > 0 then\n    output("positif")\nendif',
		exampleGo: 'if x > 0 {\n    fmt.Println("positif")\n}',
	},
	{
		keyword: 'then',
		category: 'control',
		teluSyntax: 'if <kondisi> then',
		goEquivalent: '{ (pembuka blok if)',
		description: 'Penanda awal blok aksi setelah kondisi `if` atau `else if`.',
	},
	{
		keyword: 'else',
		category: 'control',
		teluSyntax: 'else',
		goEquivalent: '} else {',
		description: 'Cabang alternatif jika kondisi `if` bernilai `false`. Untuk cabang bersyarat gunakan dua kata `else if`.',
	},
	{
		keyword: 'else if',
		category: 'control',
		aliases: ['elseif'],
		teluSyntax: 'else if <kondisi> then',
		goEquivalent: '} else if <kondisi> {',
		description: 'Cabang percabangan bersyarat lanjutan (standar Alpro 1 & 2 menggunakan dua kata `else if`).',
	},
	{
		keyword: 'endif',
		category: 'control',
		teluSyntax: 'endif',
		goEquivalent: '} (penutup blok if)',
		description: 'Penutup blok percabangan `if`.',
	},
	{
		keyword: 'depend on',
		category: 'control',
		teluSyntax: 'depend on <ekspresi> ... <nilai>: ... otherwise: ... end',
		goEquivalent: 'switch <ekspresi> { case <nilai>: ... default: ... }',
		description:
			'Struktur pemilihan kasus berbasis nilai (Modul 11 & 1.4). Mendukung multi-nilai dipisah koma, cabang `otherwise:`/`default:`, dan penutup `end` atau `endcase` (di Go tanpa `break`).',
		examplePseudo:
			"depend on indeks\n    'A' :\n        output(\"Sangat Baik\")\n    'B', 'C' :\n        output(\"Lulus\")\n    otherwise :\n        output(\"Mengulang\")\nend",
		exampleGo:
			'switch indeks {\ncase \'A\':\n    fmt.Println("Sangat Baik")\ncase \'B\', \'C\':\n    fmt.Println("Lulus")\ndefault:\n    fmt.Println("Mengulang")\n}',
	},
	{
		keyword: 'otherwise',
		category: 'control',
		teluSyntax: 'otherwise : <aksi>',
		goEquivalent: 'default:',
		description:
			'Cabang alternatif default pada blok `depend on` jika tidak ada nilai kasus yang cocok (sinonim `default:`).',
	},
	{
		keyword: 'default',
		category: 'control',
		teluSyntax: 'default : <aksi>',
		goEquivalent: 'default:',
		description:
			'Cabang alternatif default pada blok `depend on` jika tidak ada nilai kasus yang cocok (sinonim `otherwise:`).',
	},
	{
		keyword: 'endcase',
		category: 'control',
		teluSyntax: 'endcase',
		goEquivalent: '} (penutup blok switch)',
		description: 'Penutup blok pemilihan `depend on` (alternatif baku selain `end`, Modul 1.4).',
	},
	{
		keyword: 'end',
		category: 'control',
		teluSyntax: 'end',
		goEquivalent: '} (penutup blok switch)',
		description: 'Penutup blok pemilihan `depend on` (Modul 11 Tabel 11-1, sinonim `endcase`).',
	},
	{
		keyword: 'for',
		category: 'control',
		teluSyntax: 'for <i> <- <awal> to <akhir> do ... endfor',
		goEquivalent: 'for i = awal; i <= akhir; i++ { ... }',
		description: 'Perulangan berbasis pencacah inklusif (`awal` sampai `akhir`, naik 1 tiap iterasi). Wajib ditutup dengan `endfor`.',
		examplePseudo: 'for i <- 1 to n do\n    output(i)\nendfor',
		exampleGo: 'for i = 1; i <= n; i++ {\n    fmt.Println(i)\n}',
	},
	{
		keyword: 'to',
		category: 'control',
		teluSyntax: 'for <i> <- <awal> to <akhir> do',
		goEquivalent: '; i <= <akhir>; i++',
		description: 'Batas akhir inklusif pada perulangan `for`.',
	},
	{
		keyword: 'do',
		category: 'control',
		teluSyntax: 'while <kondisi> do | for ... do',
		goEquivalent: '{ (pembuka blok loop)',
		description: 'Penanda awal tubuh perulangan `for` dan `while`.',
	},
	{
		keyword: 'endfor',
		category: 'control',
		teluSyntax: 'endfor',
		goEquivalent: '} (penutup blok for)',
		description: 'Penutup blok perulangan `for`.',
	},
	{
		keyword: 'while',
		category: 'control',
		teluSyntax: 'while <kondisi> do ... endwhile',
		goEquivalent: 'for <kondisi> { ... }',
		description: 'Perulangan pre-test: selama `<kondisi>` bernilai `true`, tubuh loop dijalankan. Wajib ditutup dengan `endwhile`.',
		examplePseudo: 'while i < n do\n    i <- i + 1\nendwhile',
		exampleGo: 'for i < n {\n    i = i + 1\n}',
	},
	{
		keyword: 'endwhile',
		category: 'control',
		teluSyntax: 'endwhile',
		goEquivalent: '} (penutup blok while)',
		description: 'Penutup blok perulangan `while`.',
	},
	{
		keyword: 'repeat',
		category: 'control',
		teluSyntax: 'repeat ... until <kondisi>',
		goEquivalent: 'for selesai := false; !selesai; { ... if <kondisi> { selesai = true } }',
		description: 'Perulangan post-test: tubuh dijalankan minimal 1 kali dan berhenti ketika `<kondisi>` pada `until` bernilai `true` (tanpa `break` sesuai aturan praktikum).',
		examplePseudo: 'repeat\n    input(x)\nuntil x > 0',
		exampleGo: 'for selesai := false; !selesai; {\n    fmt.Scan(&x)\n    if x > 0 {\n        selesai = true\n    }\n}',
	},
	{
		keyword: 'until',
		category: 'control',
		teluSyntax: 'until <kondisi_berhenti>',
		goEquivalent: 'if <kondisi_berhenti> { selesai = true } }',
		description: 'Penutup blok `repeat` beserta kondisi berhenti perulangan.',
	},
];

export const SUBPROGRAM_KEYWORDS: readonly SyntaxEntry[] = [
	{
		keyword: 'procedure',
		category: 'subprogram',
		teluSyntax: 'procedure <Nama>(in <p1> : <T1>, in/out <p2> : <T2>)',
		goEquivalent: 'func <Nama>(p1 T1, p2 *T2)',
		description: 'Subprogram tanpa nilai balik. Parameter wajib mencantumkan arah aliran data (`in`, `out`, atau `in/out`).',
		examplePseudo: 'procedure tukar(in/out a, b : integer)\n{I.S. a, b terdefinisi\n F.S. nilai a dan b tertukar}\nkamus\n    temp : integer\nalgoritma\n    temp <- a\n    a <- b\n    b <- temp\nendprocedure',
		exampleGo: 'func tukar(a, b *int) {\n    var temp int\n    temp = *a\n    *a = *b\n    *b = temp\n}',
	},
	{
		keyword: 'endprocedure',
		category: 'subprogram',
		aliases: ['Endprocedure'],
		teluSyntax: 'endprocedure',
		goEquivalent: '} (penutup func prosedur)',
		description: 'Penutup blok `procedure`.',
	},
	{
		keyword: 'function',
		category: 'subprogram',
		teluSyntax: 'function <Nama>(<p1> : <T1>) -> <TipeKembali>',
		goEquivalent: 'func <Nama>(p1 T1) TipeKembali',
		description: 'Subprogram yang mengembalikan nilai melalui `return`. Parameter bersifat `in` (*pass by value*).',
		examplePseudo: 'function tambah(a, b : integer) -> integer\nalgoritma\n    return a + b\nendfunction',
		exampleGo: 'func tambah(a, b int) int {\n    return a + b\n}',
	},
	{
		keyword: 'endfunction',
		category: 'subprogram',
		aliases: ['Endfunction'],
		teluSyntax: 'endfunction',
		goEquivalent: '} (penutup func fungsi)',
		description: 'Penutup blok `function`.',
	},
	{
		keyword: 'in',
		category: 'subprogram',
		teluSyntax: 'in <param> : <tipe>',
		goEquivalent: '<param> <tipe> (pass by value)',
		description: 'Mode parameter masukan (hanya dibaca, *pass by value*).',
	},
	{
		keyword: 'out',
		category: 'subprogram',
		teluSyntax: 'out <param> : <tipe>',
		goEquivalent: '<param> *<tipe> (pointer)',
		description: 'Mode parameter keluaran (*pass by reference* menggunakan pointer `*T` di Go).',
	},
	{
		keyword: 'in/out',
		category: 'subprogram',
		teluSyntax: 'in/out <param> : <tipe>',
		goEquivalent: '<param> *<tipe> (pointer)',
		description: 'Mode parameter masukan sekaligus keluaran (*pass by reference*). Di Go menjadi pointer `*T`, dipanggil dengan `&arg`.',
		examplePseudo: 'procedure isi(in/out n : integer)',
		exampleGo: 'func isi(n *int) // panggil: isi(&n)',
	},
	{
		keyword: 'return',
		category: 'subprogram',
		teluSyntax: 'return <ekspresi>',
		goEquivalent: 'return <ekspresi>',
		description: 'Mengembalikan hasil dari sebuah `function`.',
	},
];

export const IO_KEYWORDS: readonly SyntaxEntry[] = [
	{
		keyword: 'input',
		category: 'io',
		aliases: ['read', 'scan'],
		teluSyntax: 'input(<var1>, <var2>, ...)',
		goEquivalent: 'fmt.Scan(&var1, &var2, ...)',
		description: 'Membaca masukan dari pengguna ke satu atau lebih variabel.',
		examplePseudo: 'input(x, y)',
		exampleGo: 'fmt.Scan(&x, &y)',
		snippet: 'input(${1:x})',
	},
	{
		keyword: 'output',
		category: 'io',
		aliases: ['write', 'print'],
		teluSyntax: 'output(<ekspresi1>, <ekspresi2>, ...)',
		goEquivalent: 'fmt.Println(ekspresi1, ekspresi2, ...)',
		description: 'Menampilkan data atau hasil ke layar.',
		examplePseudo: 'output("Hasil:", x)',
		exampleGo: 'fmt.Println("Hasil:", x)',
		snippet: 'output(${1:x})',
	},
	{
		keyword: 'len',
		category: 'io',
		teluSyntax: 'len(<string>)',
		goEquivalent: 'len(s)',
		description: 'Fungsi bawaan untuk menghitung panjang string.',
	},
];

export const OPERATORS: readonly SyntaxEntry[] = [
	{
		keyword: '<-',
		category: 'operator',
		aliases: ['←'],
		teluSyntax: '<variabel> <- <ekspresi>',
		goEquivalent: '=',
		description: 'Operator penugasan (assignment) baku notasi algoritmik Tel-U.',
		examplePseudo: 'x <- 10',
		exampleGo: 'x = 10',
	},
	{
		keyword: '->',
		category: 'operator',
		aliases: ['→'],
		teluSyntax: 'function <Nama>(...) -> <TipeKembali>',
		goEquivalent: 'func <Nama>(...) <TipeKembali>',
		description: 'Penanda tipe nilai balik pada deklarasi `function`.',
	},
	{
		keyword: 'div',
		category: 'operator',
		teluSyntax: '<a> div <b>',
		goEquivalent: '/ (pembagian int)',
		description: 'Operator pembagian bilangan bulat (integer division). Contoh: `7 div 2` menghasilkan `3`.',
		examplePseudo: 'mid <- (left + right) div 2',
		exampleGo: 'mid = (left + right) / 2',
	},
	{
		keyword: 'mod',
		category: 'operator',
		teluSyntax: '<a> mod <b>',
		goEquivalent: '%',
		description: 'Operator sisa pembagian (modulo). Contoh: `7 mod 2` menghasilkan `1`.',
		examplePseudo: 'if x mod 2 == 0 then',
		exampleGo: 'if x % 2 == 0 {',
	},
	{
		keyword: 'and',
		category: 'operator',
		teluSyntax: '<kondisi1> and <kondisi2>',
		goEquivalent: '&&',
		description: 'Operator logika DAN (bernilai `true` hanya jika kedua operand `true`).',
	},
	{
		keyword: 'or',
		category: 'operator',
		teluSyntax: '<kondisi1> or <kondisi2>',
		goEquivalent: '||',
		description: 'Operator logika ATAU (bernilai `true` jika minimal salah satu operand `true`).',
	},
	{
		keyword: 'not',
		category: 'operator',
		teluSyntax: 'not <kondisi>',
		goEquivalent: '!',
		description: 'Operator negasi logika (membalik `true` menjadi `false` dan sebaliknya).',
	},
	{
		keyword: '!=',
		category: 'operator',
		aliases: ['<>'],
		teluSyntax: '<a> != <b>',
		goEquivalent: '!=',
		description: 'Operator relasional pertidaksamaan (tidak sama dengan).',
	},
	{
		keyword: '==',
		category: 'operator',
		teluSyntax: '<a> == <b>',
		goEquivalent: '==',
		description: 'Operator relasional persamaan (sama dengan).',
	},
];

export const LITERALS: readonly SyntaxEntry[] = [
	{
		keyword: 'true',
		category: 'literal',
		aliases: ['TRUE'],
		teluSyntax: 'true',
		goEquivalent: 'true',
		description: 'Nilai literal boolean benar.',
	},
	{
		keyword: 'false',
		category: 'literal',
		aliases: ['FALSE'],
		teluSyntax: 'false',
		goEquivalent: 'false',
		description: 'Nilai literal boolean salah.',
	},
];

export const ALL_SYNTAX_ENTRIES: readonly SyntaxEntry[] = [
	...STRUCTURE_KEYWORDS,
	...BASIC_TYPES,
	...CONTROL_FLOW_KEYWORDS,
	...SUBPROGRAM_KEYWORDS,
	...IO_KEYWORDS,
	...OPERATORS,
	...LITERALS,
];

/** Canonical block open/close pairs used by Linter & Converter */
export const BLOCK_PAIRS: readonly BlockPair[] = [
	{ open: 'program', close: 'endprogram', strictOnly: true, label: 'program ... endprogram' },
	{ open: 'procedure', close: 'endprocedure', label: 'procedure ... endprocedure' },
	{ open: 'function', close: 'endfunction', label: 'function ... endfunction' },
	{ open: 'if', close: 'endif', label: 'if ... endif' },
	{ open: 'depend on', close: 'end', closeAliases: ['endcase'], label: 'depend on ... end / endcase' },
	{ open: 'while', close: 'endwhile', label: 'while ... endwhile' },
	{ open: 'for', close: 'endfor', label: 'for ... endfor' },
	{ open: 'repeat', close: 'until', label: 'repeat ... until' },
];

/** Fast case-insensitive lookup map by primary keyword and alias */
export const SYNTAX_LOOKUP: ReadonlyMap<string, SyntaxEntry> = (() => {
	const map = new Map<string, SyntaxEntry>();
	for (const entry of ALL_SYNTAX_ENTRIES) {
		map.set(entry.keyword.toLowerCase(), entry);
		if (entry.aliases) {
			for (const alias of entry.aliases) {
				map.set(alias.toLowerCase(), entry);
			}
		}
	}
	return map;
})();

const BASIC_TYPE_TO_GO: Readonly<Record<string, string>> = {
	integer: 'int',
	real: 'float64',
	char: 'rune',
	karakter: 'rune',
	string: 'string',
	boolean: 'bool',
	logikal: 'bool',
};

/** Maps a Tel-U basic type name to its Go equivalent (returns original for custom types) */
export function mapBasicTypeToGo(teluType: string): string {
	const normalized = teluType.trim().toLowerCase();
	return BASIC_TYPE_TO_GO[normalized] ?? teluType.trim();
}

/** Converts Tel-U logical/arithmetic/relational operators in an expression to Go syntax */
export function mapExpressionOperatorsToGo(expr: string): string {
	return expr
		.replace(/\bdiv\b/gi, '/')
		.replace(/\bmod\b/gi, '%')
		.replace(/\band\b/gi, '&&')
		.replace(/\bor\b/gi, '||')
		.replace(/\bnot\b(?:\s+|(?=\())/gi, '!')
		.replace(/<>/g, '!=')
		.replace(/\bTRUE\b/g, 'true')
		.replace(/\bFALSE\b/g, 'false');
}

/** Looks up a SyntaxEntry by keyword or alias (case-insensitive) */
export function findSyntaxEntry(token: string): SyntaxEntry | undefined {
	return SYNTAX_LOOKUP.get(token.trim().toLowerCase());
}

const HOVER_SPECIAL_TOKEN_PATTERNS: readonly RegExp[] = [
	/\bin\/out\b/gi,
	/\belse\s+if\b/gi,
	/\bdepend\s+on(?=\s|\()/gi,
	/<-|←|->|→|!=|<>|==/g,
];

const CONTROL_AND_SWITCH_HOVER_KEYWORDS = new Set([
	'if',
	'then',
	'else',
	'else if',
	'elseif',
	'endif',
	'depend on',
	'otherwise',
	'default',
	'endcase',
	'end',
	'for',
	'to',
	'do',
	'endfor',
	'while',
	'endwhile',
	'repeat',
	'until',
]);

/** Masks comments (`//`, `{...}`, `/*...*\/`) and string/char literals with spaces while preserving coordinates; also returns comment-only stripped lines so literal headers like `depend on "A"` keep their expression context */
function maskDocumentForHover(documentText: string): {
	maskedLines: string[];
	commentStrippedLines: string[];
} {
	const rawLines = documentText.split(/\r?\n/);
	const maskedLines: string[] = [];
	const commentStrippedLines: string[] = [];
	let blockComment: '{' | '/*' | null = null;

	for (const line of rawLines) {
		const out = line.split('');
		const noComment = line.split('');
		let quote: '"' | "'" | null = null;
		for (let i = 0; i < out.length; i++) {
			const ch = out[i];
			const next = out[i + 1];
			if (blockComment === '{') {
				out[i] = ' ';
				noComment[i] = ' ';
				if (ch === '}') {
					blockComment = null;
				}
				continue;
			}
			if (blockComment === '/*') {
				out[i] = ' ';
				noComment[i] = ' ';
				if (ch === '*' && next === '/') {
					out[i + 1] = ' ';
					noComment[i + 1] = ' ';
					i++;
					blockComment = null;
				}
				continue;
			}
			if (quote) {
				out[i] = ' ';
				if (ch === '\\' && i + 1 < out.length) {
					out[i + 1] = ' ';
					i++;
					continue;
				}
				if (ch === quote) {
					quote = null;
				}
				continue;
			}
			if (ch === '/' && next === '/') {
				for (let j = i; j < out.length; j++) {
					out[j] = ' ';
					noComment[j] = ' ';
				}
				break;
			}
			if (ch === '{') {
				out[i] = ' ';
				noComment[i] = ' ';
				blockComment = '{';
				continue;
			}
			if (ch === '/' && next === '*') {
				out[i] = ' ';
				out[i + 1] = ' ';
				noComment[i] = ' ';
				noComment[i + 1] = ' ';
				i++;
				blockComment = '/*';
				continue;
			}
			if (ch === '"' || ch === "'") {
				out[i] = ' ';
				quote = ch;
				continue;
			}
		}
		maskedLines.push(out.join(''));
		commentStrippedLines.push(noComment.join(''));
	}
	return { maskedLines, commentStrippedLines };
}

/**
 * Document-aware hover token resolver (O2-43):
 * - Suppresses hover inside comments (`//`, `{...}`, `/*...*\/`) and string/char literals.
 * - Suppresses control-flow/switch hover on variable/field/type/const declarations in `kamus`/`struct`
 *   (e.g. `default : Ukuran`, `otherwise : Ukuran`, `end : integer`, `type End < ... >`).
 * - Resolves composite tokens (`depend on`, `else if`, `in/out`) and context-guarded `end`/`otherwise`/`default`.
 */
export function extractHoverTokenAtPosition(
	documentText: string,
	line: number,
	character: number,
	assumeAlgoritmaContext = false
): { token: string; startCol: number; endCol: number } | undefined {
	const { maskedLines, commentStrippedLines } = maskDocumentForHover(documentText);
	if (line < 0 || line >= maskedLines.length) {
		return undefined;
	}

	// Determine section (`top` / `kamus` / `algoritma`), `inStruct`, and active `depend on` depth at `line`
	let section: 'top' | 'kamus' | 'algoritma' = assumeAlgoritmaContext ? 'algoritma' : 'top';
	let inStruct = false;
	let dependDepth = assumeAlgoritmaContext ? 1 : 0;

	for (let i = 0; i < line; i++) {
		const t = maskedLines[i].trim();
		const tWithLit = commentStrippedLines[i].trim();
		if (!tWithLit) {
			continue;
		}
		if (inStruct) {
			if (t.includes('>')) {
				inStruct = false;
			} else if (
				/^(?:program|procedure|function|kamus|algoritma|endprogram|endprocedure|endfunction)\b/i.test(
					t
				)
			) {
				inStruct = false;
			} else {
				continue;
			}
		}
		if (/^type\s+[A-Za-z_]\w*\s*:?\s*</i.test(t)) {
			if (!t.includes('>')) {
				inStruct = true;
			}
			continue;
		}
		if (/^kamus\b/i.test(t)) {
			section = 'kamus';
			continue;
		}
		if (/^algoritma\b/i.test(t)) {
			section = 'algoritma';
			dependDepth = 0;
			continue;
		}
		if (/^(?:endprogram|endprocedure|endfunction)\b/i.test(t)) {
			section = 'top';
			dependDepth = 0;
			continue;
		}
		if (section === 'algoritma') {
			const depHeader = /^(\s*depend\s+on(?:\s+|(?=\()))(.*)$/i.exec(commentStrippedLines[i]);
			if (depHeader) {
				const restLit = depHeader[2];
				const restMasked = maskedLines[i].slice(depHeader[1].length);
				if (restLit.trim()) {
					const inlineEnd =
						restMasked.includes(':') ||
						(() => {
							const em = /(?:^|\s)(end|endcase)\s*$/i.exec(restMasked);
							if (!em) {
								return false;
							}
							const before = restLit.slice(0, em.index).trimEnd();
							return (
								before.length > 0 &&
								!/[+\-*/%&|^<>=!.,([\s]$/.test(before) &&
								!/\b(?:div|mod|and|or|not)$/i.test(before)
							);
						})();
					if (!inlineEnd) {
						dependDepth++;
					}
				}
			} else if (/^(?:end|endcase)$/i.test(t) && dependDepth > 0) {
				dependDepth--;
			}
		}
	}

	const maskedLine = maskedLines[line];
	const commentStrippedLine = commentStrippedLines[line];
	if (character < 0 || character > maskedLine.length) {
		return undefined;
	}

	// Detect declared identifier positions on declaration lines (variable/field/type/const/subprogram names)
	const lineTrimmed = maskedLine.trim();
	const isKamusOrStructDecl = section === 'kamus' || inStruct;
	const firstColonIdx = (() => {
		let p = 0;
		let b = 0;
		for (let i = 0; i < maskedLine.length; i++) {
			const c = maskedLine[i];
			if (c === '(') {
				p++;
			} else if (c === ')') {
				p = Math.max(0, p - 1);
			} else if (c === '[') {
				b++;
			} else if (c === ']') {
				b = Math.max(0, b - 1);
			} else if (p === 0 && b === 0 && c === ':' && maskedLine[i + 1] !== '=') {
				return i;
			}
		}
		return -1;
	})();

	const declNameMatch =
		/^\s*(?:program|procedure|function|type|constant|const)\s+([A-Za-z_]\w*)\b/i.exec(maskedLine);
	const isOnDeclaredHeaderName = (start: number, end: number): boolean => {
		if (!declNameMatch) {
			return false;
		}
		const nameStart = maskedLine.indexOf(declNameMatch[1], declNameMatch.index + declNameMatch[0].length - declNameMatch[1].length);
		return start >= nameStart && end <= nameStart + declNameMatch[1].length;
	};

	const isOnKamusVarName = (start: number): boolean => {
		if (!isKamusOrStructDecl || firstColonIdx === -1) {
			return false;
		}
		if (/^(?:procedure|function|type|constant|const)\b/i.test(lineTrimmed)) {
			return false;
		}
		return start < firstColonIdx;
	};

	const checkAllowed = (
		token: string,
		startCol: number,
		endCol: number
	): { token: string; startCol: number; endCol: number } | undefined => {
		const lower = token.toLowerCase();
		// Never show keyword hover on struct field names after `.` (e.g. `data.end`, `data.default`, `data.to`)
		if (startCol > 0 && maskedLine[startCol - 1] === '.') {
			return undefined;
		}
		if (isOnDeclaredHeaderName(startCol, endCol)) {
			return undefined;
		}
		if (isOnKamusVarName(startCol)) {
			return undefined;
		}
		if (isKamusOrStructDecl && CONTROL_AND_SWITCH_HOVER_KEYWORDS.has(lower)) {
			return undefined;
		}
		const isLeadingToken = maskedLine.slice(0, startCol).trim() === '';
		if (lower === 'depend on') {
			if (
				section !== 'algoritma' ||
				!isLeadingToken ||
				!/^\s*depend\s+on(?:\s+|(?=\())\S/i.test(commentStrippedLine)
			) {
				return undefined;
			}
		} else if (lower === 'end') {
			if (section !== 'algoritma' || dependDepth <= 0 || !/^\s*end\s*$/i.test(maskedLine)) {
				return undefined;
			}
		} else if (lower === 'endcase') {
			if (section !== 'algoritma' || !/^\s*endcase\s*$/i.test(maskedLine)) {
				return undefined;
			}
		} else if (lower === 'otherwise' || lower === 'default') {
			if (
				section !== 'algoritma' ||
				dependDepth <= 0 ||
				!isLeadingToken ||
				!/^\s*(?:otherwise|default)\s*:(?!\s*(?:integer|real|char|string|boolean|array)\b)/i.test(
					maskedLine
				)
			) {
				return undefined;
			}
		}
		return { token, startCol, endCol };
	};

	for (const pattern of HOVER_SPECIAL_TOKEN_PATTERNS) {
		pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = pattern.exec(maskedLine)) !== null) {
			const start = match.index;
			const end = start + match[0].length;
			if (character >= start && character <= end) {
				const normalized = match[0].replace(/\s+/g, ' ');
				return checkAllowed(normalized, start, end);
			}
		}
	}

	const wordRe = /[A-Za-z_]\w*/g;
	let wordMatch: RegExpExecArray | null;
	while ((wordMatch = wordRe.exec(maskedLine)) !== null) {
		const start = wordMatch.index;
		const end = start + wordMatch[0].length;
		if (character < start || character > end) {
			continue;
		}
		return checkAllowed(wordMatch[0], start, end);
	}

	return undefined;
}

/**
 * Single-line hover token resolver (delegates to `extractHoverTokenAtPosition` with single-line context).
 */
export function extractHoverTokenFromLine(
	lineText: string,
	character: number
): { token: string; startCol: number; endCol: number } | undefined {
	return extractHoverTokenAtPosition(lineText, 0, character, true);
}

/**
 * Determines whether a keyword completion entry is already covered by a loaded snippet prefix
 * (preventing duplicate completion items when Orang 1 defines snippets such as `depend`/`dependon`).
 */
export function isKeywordManagedBySnippets(
	keyword: string,
	staticManaged: ReadonlySet<string>,
	loadedSnippetPrefixes: ReadonlySet<string>
): boolean {
	const lower = keyword.toLowerCase();
	if (staticManaged.has(lower) || loadedSnippetPrefixes.has(lower)) {
		return true;
	}
	if (lower === 'depend on') {
		return loadedSnippetPrefixes.has('depend') || loadedSnippetPrefixes.has('dependon');
	}
	return false;
}
