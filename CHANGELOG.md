# Catatan perubahan

## 1.1.0

- Percabangan `depend on` mendukung beberapa nilai per cabang, `otherwise` atau `default`, serta penutup `end` atau `endcase`. Tersedia pewarnaan sintaks, pelipatan blok, snippet di mode Practice, validasi label kasus, dan konversi ke `switch` di Go.
- Saran kata bawaan VS Code dinonaktifkan secara default untuk berkas `.alg` di mode Exam dan Practice.
- Di mode Practice dengan `editor.formatOnType` aktif, Enter meratakan penutup blok `depend on` dan penutup blok yang membungkusnya, termasuk `endprogram`, `endprocedure`, dan `endfunction`.

## 1.0.1

- Perbaikan `input(...)` untuk `char`: mendukung karakter berurutan, pembacaan setelah `integer`, dan baris baru CRLF Windows.
- Validasi tipe variabel di `kamus` (`karakter` dan `logikal` diterima di mode Relaxed, ditolak di mode Strict).
- Dukungan deklarasi konstanta tanpa tipe eksplisit (misalnya `const PI = 3.14`).
- Dukungan konversi tipe `integer`, `real`, dan `char`, termasuk konstanta pecahan serta selisih dua `char` yang bertipe `integer`.
- Operator `&^` tidak lagi diubah menjadi `math.Pow`, dan pesan kesalahan untuk `!` kini lebih jelas mengarahkan ke `not`.
- Tipe alias dari `real` (misalnya `Desimal`) kini dapat ditukar dengan tipe `real` biasa saat penugasan, pengembalian nilai, maupun argumen.

## 1.0.0

### Menulis pseudocode

- Berkas `.alg` mendukung pewarnaan sintaks, pelipatan blok, pasangan kurung otomatis, dan penyelarasan komentar `I.S.` serta `F.S.`.
- Editor Markdown mewarnai blok kode berlabel `alg`, `pseudo`, dan `telu-pseudo`.
- Mode Practice menyediakan 17 awalan snippet, saran sesuai konteks, dan penjelasan kata kunci beserta padanannya di Go.
- Mode Exam menonaktifkan snippet, saran kode, hover, dan linter dari ekstensi ini, serta saran inline di berkas `.alg`. Pengaturan saran inline dipulihkan saat kembali ke Practice. Convert to Go tetap tersedia. Pengguna dapat beralih mode dari bilah status.
- Ekstensi memiliki logo baru dan berkas `.alg` memiliki ikon sendiri.

### Pemeriksaan dan konversi

- Linter menandai kesalahan penugasan, blok yang belum ditutup, variabel yang belum dideklarasikan, deklarasi tipe dan field yang keliru, serta ekspresi yang tidak lengkap.
- Pilihan `strict` dan `relaxed` mengatur validasi. Pilihan `smart`, `onSave`, dan `always` mengatur waktu pemeriksaan.
- **Convert to Go** membuka kode di editor sebelah. Konversi mencakup array, struct, prosedur, fungsi, parameter `in/out`, pembagian riil dan bulat, serta pangkat dengan `^`. Instruksi yang belum dikenali muncul sebagai komentar `// TODO:`.

### Catatan penggunaan

- Saran kata bawaan VS Code atau ekstensi lain masih dapat muncul dalam mode Exam.
- Go menolak hasil konversi jika operasi campuran `integer` dan tipe bentukan dari `real`, misalnya `type Desimal : real`, disimpan ke variabel `real` biasa. Gunakan tipe bentukan yang sama untuk variabel tujuan.
- Go menolak variabel yang dideklarasikan tetapi tidak dipakai. Linter belum menandainya.
- Enter setelah penutup komentar `F.S.` yang memuat URL atau kutipan dapat menyisakan satu spasi ekstra.
