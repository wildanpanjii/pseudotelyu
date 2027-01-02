# Tel-U Pseudocode (Go Edition)

Tulis notasi algoritmik Telkom University di berkas `.alg`. Saat latihan, VS Code dapat menandai kesalahan, melengkapi kode, dan membuat kerangka program Go. Untuk mengerjakan soal tanpa bantuan otomatis saat mengetik, gunakan mode **Exam**.

Ini proyek mahasiswa, bukan produk resmi Telkom University.

## Pasang

Butuh VS Code 1.85.0 atau lebih baru.

1. Buka tab **Extensions** (`Ctrl+Shift+X`).
2. Cari `Tel-U Pseudocode`.
3. Pilih **Tel-U Pseudocode (Go Edition)**, lalu klik **Install**.

Untuk menulis pseudocode dan membuat kode Go, cukup pasang ekstensi ini. Untuk menjalankan kode Go hasil konversi, pasang juga [Go](https://go.dev/doc/install).

Tanpa koneksi ke Marketplace, pasang dari berkas `telu-pseudocode-go-1.1.0.vsix`: buka **Extensions**, klik menu **...**, lalu pilih **Install from VSIX...**.

## Cara pakai

1. Buka sebuah folder (**File → Open Folder**).
2. Buat berkas baru berakhiran `.alg`, misalnya `latihan.alg`. Bilah status harus menunjukkan **Tel-U Pseudocode**.
3. Di baris kosong, ketik `prog`, tekan **Ctrl+Space**, lalu pilih snippet untuk membuat kerangka program.
4. Isi `kamus` dengan deklarasi variabel dan `algoritma` dengan langkah program.
5. Simpan (`Ctrl+S`). Kesalahan ditandai garis bawah dan terdaftar di panel **Problems** (`Ctrl+Shift+M`).
6. Arahkan kursor ke kata kunci untuk melihat penjelasannya.
7. Klik **Convert to Go** di bilah status, atau tekan `Ctrl+Shift+P` lalu jalankan `Tel-U Pseudo: Convert to Go`.
8. Saat ujian atau latihan mandiri, klik **Tel-U: Practice** di bilah status untuk berpindah ke mode **Exam**.

Agar indentasi blok `depend on` rata otomatis saat menekan Enter, aktifkan pengaturan `editor.formatOnType`.

## Coba program pertama

Salin program ini ke `latihan.alg`. Program menjumlahkan bilangan genap dari 1 sampai batas yang kamu masukkan.

```alg
program JumlahGenap
kamus
    n, i, jumlah : integer
algoritma
    input(n)
    jumlah <- 0
    for i <- 1 to n do
        if i mod 2 == 0 then
            jumlah <- jumlah + i
        endif
    endfor
    output(jumlah)
endprogram
```

1. Simpan berkas dalam mode **Practice**. Buka panel **Problems** untuk melihat hasil pemeriksaan.
2. Coba hapus `<-` pada baris `jumlah <- 0` lalu simpan. Linter akan menandai baris `jumlah 0`. Kembalikan tanda `<-` sebelum melanjutkan.
3. Klik **Convert to Go** di bilah status atau jalankan `Tel-U Pseudo: Convert to Go` lewat Command Palette.
4. Kode Go terbuka di editor sebelah. Simpan sebagai `main.go`, buka terminal di folder yang sama, lalu jalankan `go run main.go`.
5. Masukkan `6` dan tekan Enter. Hasilnya `12`, yaitu 2 + 4 + 6.

Konversi menghasilkan kerangka kode. Periksa baris `// TODO:` untuk instruksi yang perlu ditulis sendiri. Linter memeriksa notasi dan beberapa kesalahan umum. Tetap uji logika program dengan masukan yang hasilnya sudah diketahui.

## Mode belajar

Klik **Tel-U: Practice** atau **Tel-U: Exam** di bilah status saat berkas `.alg` aktif. Kamu juga bisa menjalankan `Tel-U Pseudo: Toggle Practice / Exam Mode` dari Command Palette.

| Fitur | Practice | Exam |
| --- | --- | --- |
| Pewarnaan sintaks dan pasangan kurung | Aktif | Aktif |
| Snippet dan pelengkapan kode Tel-U | Aktif | Nonaktif |
| Pemeriksaan kesalahan dan penjelasan saat kursor diarahkan ke kata kunci | Aktif | Nonaktif |
| Saran inline di berkas `.alg`, termasuk dari ekstensi AI | Mengikuti pengaturanmu | Nonaktif |
| Convert to Go | Aktif | Aktif |

Untuk mematikan saran inline, mode Exam mengubah `editor.inlineSuggest.enabled` khusus bahasa Tel-U Pseudocode di pengaturan VS Code. Nilai semula dikembalikan saat kamu kembali ke Practice, jadi kembalilah ke Practice sebelum mencopot ekstensi.

Saran kata bawaan VS Code dinonaktifkan secara default untuk berkas `.alg` di mode Practice dan Exam. Pengaturan `[telu-pseudo]` dapat mengganti nilai `editor.wordBasedSuggestions` ini. Ekstensi lain masih bisa menawarkan saran.

## Pengaturan

Cari `teluPseudo` di Settings. Nilai pertama pada setiap baris adalah bawaan. Ketiga pengaturan ini bisa dibedakan per folder dalam satu workspace.

| Pengaturan | Pilihan | Fungsi |
| --- | --- | --- |
| `teluPseudo.studyMode` | `practice`, `exam` | Mengatur bantuan belajar. |
| `teluPseudo.mode` | `strict`, `relaxed` | Strict mewajibkan `endprogram`. Relaxed mengizinkan program tanpa penutup tersebut. |
| `teluPseudo.lintOnType` | `smart`, `onSave`, `always` | Mengatur waktu pemeriksaan saat Practice aktif. |

Dalam mode `smart`, pemeriksaan berjalan 350 ms setelah kamu berhenti mengetik. Peringatan penutup program, prosedur, atau fungsi ditunda selama bagian `algoritma` belum ditulis. Pilih `always` untuk pemeriksaan penuh setelah jeda atau `onSave` untuk memeriksa saat membuka dan menyimpan berkas.

## Snippet dan Markdown

Dalam mode Practice, ketik awalan seperti `prog` pada baris kosong, tekan **Ctrl+Space**, pilih snippet, lalu tekan **Tab** untuk berpindah antarbagian.

| Kerangka | Awalan |
| --- | --- |
| Program utama | `prog`, `program` |
| Tipe bentukan | `struct`, `type` |
| Prosedur dan fungsi | `proc`, `procedure`, `func`, `function` |
| Percabangan | `if`, `ifelse`, `ifelseif`, `elif`, `elseif` |
| Perulangan | `for`, `while`, `repeat` |
| Percabangan `depend on` | `depend`, `dependon`, `dependcase`, `switch` |
| Komentar spesifikasi | `isfs` |

Di editor Markdown, beri label `alg`, `pseudo`, atau `telu-pseudo` pada blok kode agar sintaks pseudocode diberi warna.

## Acuan notasi

- Gunakan `<-` untuk penugasan dan `==` untuk membandingkan nilai.
- Deklarasikan variabel di `kamus`, misalnya `nilai : real`. Tulis langkah program di `algoritma`.
- Gunakan `/` untuk pembagian riil, `div` untuk pembagian bulat, `mod` untuk sisa pembagian, dan `^` untuk pangkat.
- Gunakan `not` untuk membalik kondisi dan `!=` untuk memeriksa dua nilai yang berbeda.
- Tutup percabangan dan perulangan dengan `endif`, `endwhile`, `endfor`, atau `until` diikuti kondisi.
- Percabangan banyak pilihan memakai `depend on`, ditutup dengan `end` atau `endcase`. Cabang sisanya ditulis `otherwise` atau `default`.
- Gunakan `//` untuk komentar satu baris atau `{ ... }` untuk komentar blok.

| Notasi Tel-U | Padanan Go |
| --- | --- |
| `integer`, `real`, `char`, `string`, `boolean` | `int`, `float64`, `rune`, `string`, `bool` |
| `and`, `or`, `not`, `!=` | `&&`, `\|\|`, `!`, `!=` |
| `x ^ 2` | `math.Pow(x, 2)`, dengan konversi tipe bila perlu |
| `input(x)`, `output(x)` | `fmt.Scan(&x)`, `fmt.Println(x)` |
| `arr : array [1..10] of integer` | `var arr [11]int` agar indeks 1 sampai 10 tetap bisa dipakai |
| `procedure tukar(in/out a, b : integer)` | Parameter pointer Go memungkinkan prosedur mengubah nilai pemanggil. |

Lihat [spesifikasi notasi](docs/telu-syntax-spec.md), [contoh program](https://github.com/wildanpanjii/pseudotelyu/tree/main/examples) dan [catatan perubahan](CHANGELOG.md).

## Kendala umum

- **Tombol konversi hilang.** Aktifkan tab `.alg`, lalu pastikan mode bahasanya **Tel-U Pseudocode**.
- **Kesalahan belum ditandai.** Simpan berkas dan periksa `teluPseudo.lintOnType` serta mode belajar.
- **Go menampilkan `declared and not used`.** Ada variabel di `kamus` yang tidak pernah dipakai. Pakai atau hapus deklarasinya, lalu konversi ulang.
- **Indentasi komentar.** Setelah penutup `F.S.` yang memuat URL atau kutipan, Enter bisa menyisakan satu spasi ekstra. Hapus spasi tersebut sebelum melanjutkan.
- **Indentasi blok `depend on`.** Perapian indentasi saat mengetik tidak berjalan jika `editor.formatOnType` dimatikan (pengaturan bawaan VS Code), dan sengaja dinonaktifkan pada mode Exam. Aktifkan `editor.formatOnType` untuk perataan otomatis penuh pada cabang dan penutup blok, atau rapikan secara manual dengan `Shift+Tab`.

## Struktur Folder Tim

Untuk meminimalkan *merge conflict*, modul kerja dibagi sebagai berikut:

- `src/`, `docs/`, `images/` — **Orang 2 (Core Extension & Go Converter)**: TypeScript providers (`CompletionItemProvider`, `HoverProvider`, `Diagnostics/Linter`), perintah `Convert to Go`, spesifikasi notasi, dan aset gambar.
- `syntaxes/`, `snippets/`, `language-configuration.json` — **Orang 1 (Grammar & Declarative)**: TextMate Grammar, konfigurasi bahasa, dan code snippets.
- `examples/`, `README.md`, `CHANGELOG.md` — **Orang 3 (QA, Dokumentasi & Rilis)**: Berkas uji `.alg`, dokumentasi, dan packaging `.vsix`.

## Pengembangan dan pengemasan

Dari root repositori, gunakan Node.js beserta npm. Pasang Go untuk menyertakan pemeriksaan kompilasi dan eksekusi dalam pengujian.

```sh
npm ci
npm test
```

Untuk mencoba perubahan di VS Code, tekan **F5** dan buka salah satu berkas di `examples/` dalam jendela Extension Development Host.

Buat paket lokal dengan perintah berikut. Tahap pengemasan menjalankan kompilasi TypeScript secara otomatis.

```sh
npx @vscode/vsce@3.9.2 package --no-dependencies
```

## Aturan Kolaborasi

- Dilarang push langsung ke `main` dan `dev`.
- Buat branch fitur dari `dev`: `feat/<nama-fitur>` atau `fix/<nama-bug>`.
- Uji dengan `F5` sebelum mengirim perubahan.
- Setiap Pull Request disetujui minimal satu anggota lain. Pemeriksa memastikan tidak ada error kompilasi TypeScript, fitur lama tidak rusak, dan sesuai aturan notasi.
- `main` hanya menerima merge dari `dev` setelah QA akhir fase lulus.
- Gunakan Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`.
- Sinkronisasi 10–15 menit minimal dua kali seminggu.

**Definition of Done:** sudah di-merge ke `dev`, lolos uji pada minimal tiga berkas `.alg`, dan didokumentasikan di README jika menambah fitur baru.
