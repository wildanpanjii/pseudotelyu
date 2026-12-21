# Tel-U Pseudocode (Go Edition)

Ekstensi VS Code untuk menulis **Notasi Algoritmik gaya Telkom University** dengan rapi, dan mempermudah penerjemahannya ke **Go (Golang)**. Nama ekstensi di VS Code Marketplace: **Tel-U Pseudocode**.

> **Status:** tahap pengembangan. Fitur yang belum selesai ditandai di bagian *Rencana berikutnya*.

## Latar Belakang

Mahasiswa bidang Computing di Telkom University menuliskan rancangan algoritma dalam notasi `program` → `kamus` → `algoritma` sebelum mengimplementasikannya ke Go. Editor teks biasa tidak menyediakan pewarnaan sintaks, pelengkapan otomatis, pemeriksaan struktur blok, maupun pemetaan ke Go. Ekstensi ini dibuat untuk mengisi kekurangan tersebut.

**Target pengguna**

- Mahasiswa semester 1–3 mata kuliah Algoritma & Pemrograman atau Struktur Data.
- Asisten praktikum yang mendemonstrasikan materi dan memeriksa tugas.

**Berkas yang didukung:** `.alg`

## Fitur

### Rilis v1.0.0 (MVP)

| Fitur | Keterangan |
|---|---|
| Syntax highlighting | Pewarnaan struktur program, kontrol alur, tipe data, operator, dan komentar. |
| Code snippets | Template program utama, `type`, `procedure`, `function`, percabangan, dan perulangan. |
| Konfigurasi bahasa | Penutupan otomatis kurung dan kutip, toggle komentar (`Ctrl+/`), dan code folding. |
| Hover reference | Penjelasan notasi saat kursor diarahkan ke keyword, beserta padanannya di Go. |

### Rencana berikutnya

| Versi | Fitur |
|---|---|
| v1.1 | Linter dasar: blok belum ditutup, `=` dipakai sebagai assignment, variabel belum dideklarasikan. |
| v1.1 | Perintah `Tel-U Pseudo: Convert to Go` untuk membuat kerangka berkas `.go`. |
| v1.2+ | Dukungan C++, auto-formatter (`Shift+Alt+F`), dan ekspor ke HTML/PDF. |

Ekstensi ini tidak menjalankan pseudocode secara langsung. Eksekusi dilakukan setelah kode dikonversi ke Go, dengan `go run`.

## Contoh Penulisan

```
program HitungJumlahGenap
kamus
    n : integer
    i : integer
    jumlah : integer
algoritma
    { jumlahkan semua bilangan genap dari 1 sampai n }
    input(n)
    i <- 1
    jumlah <- 0
    while i <= n do
        if i mod 2 = 0 then
            jumlah <- jumlah + i
        endif
        i <- i + 1
    endwhile
    output(jumlah)
endprogram
```

## Aturan Notasi

1. **Struktur program:** `program <NamaProgram>`, lalu `kamus`, lalu `algoritma`. `endprogram` dipakai pada Strict Mode.
2. **Deklarasi:** variabel, `constant`, dan `type` ditulis di `kamus` dengan format `nama : tipe`.
3. **Operator:** `<-` untuk assignment. `=` hanya untuk perbandingan.
4. **Penutup blok:** `if` … `endif`, `while` … `endwhile`, `for` … `endfor`, `repeat` … `until <kondisi>`.
5. **Parameter:** parameter `procedure` wajib diberi arah `in`, `out`, atau `in/out`. `function` memakai parameter `in` dan mengembalikan nilai lewat `return` atau `->`.
6. **Komentar:** `{ ... }` untuk komentar blok, `// ...` untuk komentar satu baris.

## Pemetaan Notasi ke Go

| Elemen | Pseudocode Tel-U | Bahasa Go |
|---|---|---|
| Assignment | `x <- 10` | `x = 10` |
| Tipe dasar | `integer`, `real`, `char`, `string`, `boolean` | `int`, `float64`, `rune`/`byte`, `string`, `bool` |
| Tipe bentukan | `type Mhs < nama: string, nim: integer >` | `type Mhs struct { nama string; nim int }` |
| Array | `arr : array [1..10] of integer` | `var arr [10]int` (indeks mulai dari 0) |
| Input / output | `input(x)` / `output(x)` | `fmt.Scan(&x)` / `fmt.Println(x)` |
| Operator | `div`, `mod`, `and`, `or`, `not`, `!=` | `/`, `%`, `&&`, `\|\|`, `!`, `!=` |
| Percabangan | `if <kondisi> then ... else ... endif` | `if <kondisi> { ... } else { ... }` |
| Perulangan | `while <kondisi> do ... endwhile` | `for <kondisi> { ... }` |
| Subprogram | `procedure Foo(in x: integer, in/out y: integer)` | `func Foo(x int, y *int)` |

## Target Kualitas

- Seluruh keyword utama terwarnai akurat tanpa bentrok token.
- Snippets memangkas waktu penulisan kerangka dasar minimal 40%.
- Minimal 80% struktur kontrol dasar berhasil dikonversi menjadi kerangka Go yang valid.
- Aktivasi hanya saat berkas `.alg` dibuka, di bawah 200 ms.
- Berjalan di VS Code `^1.85.0` pada Windows, macOS, dan Linux.
- Alias keyword umum didukung (misalnya `output` dan `write`), dengan pilihan Strict Mode dan Relaxed Mode.
- Pada konversi, baris yang tidak dikenali dibungkus sebagai komentar `// TODO:`.

## Struktur Folder Tim

Untuk meminimalkan *merge conflict*, modul kerja dibagi sebagai berikut:

- `src/` — **Orang 2 (Core Extension & Go Converter)**: TypeScript providers (`CompletionItemProvider`, `HoverProvider`, `Diagnostics/Linter`) dan perintah `Convert to Go`.
- `syntaxes/`, `snippets/`, `language-configuration.json` — **Orang 1 (Grammar & Declarative)**: TextMate Grammar, konfigurasi bahasa, dan code snippets.
- `examples/`, `README.md`, `CHANGELOG.md` — **Orang 3 (QA, Dokumentasi & Rilis)**: Berkas uji `.alg`, dokumentasi, dan packaging `.vsix`.

## Menjalankan Secara Lokal

1. Jalankan `npm install`.
2. Jalankan `npm run compile`.
3. Buka folder ini di VS Code lalu tekan **`F5`** untuk menjalankan **Extension Development Host**.
4. Buat atau buka berkas `.alg` di jendela baru tersebut.

## Aturan Kolaborasi

- Dilarang push langsung ke `main` dan `dev`.
- Buat branch fitur dari `dev`: `feat/<nama-fitur>` atau `fix/<nama-bug>`.
- Uji dengan `F5` sebelum mengirim perubahan.
- Setiap Pull Request disetujui minimal satu anggota lain. Pemeriksa memastikan tidak ada error kompilasi TypeScript, fitur lama tidak rusak, dan sesuai aturan notasi.
- `main` hanya menerima merge dari `dev` setelah QA akhir fase lulus.
- Gunakan Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`.
- Sinkronisasi 10–15 menit minimal dua kali seminggu.

**Definition of Done:** sudah di-merge ke `dev`, lolos uji pada minimal tiga berkas `.alg`, dan didokumentasikan di README jika menambah fitur baru.
