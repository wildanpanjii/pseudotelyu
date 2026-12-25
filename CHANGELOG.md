# Catatan perubahan

## 1.0.0

### Menulis pseudocode

- Berkas `.alg` mendukung pewarnaan sintaks, pelipatan blok, pasangan kurung otomatis, dan penyelarasan komentar `I.S.` serta `F.S.`.
- Editor Markdown mewarnai blok kode berlabel `alg`, `pseudo`, dan `telu-pseudo`.
- Mode Practice menyediakan 17 awalan snippet, saran sesuai konteks, dan penjelasan kata kunci beserta padanannya di Go.
- Mode Exam menonaktifkan snippet, saran kode, hover, linter, dan konversi dari ekstensi ini. Pengguna dapat beralih mode dari bilah status.

### Pemeriksaan dan konversi

- Linter menandai kesalahan penugasan, blok yang belum ditutup, variabel yang belum dideklarasikan, deklarasi tipe dan field yang keliru, serta ekspresi yang tidak lengkap.
- Pilihan `strict` dan `relaxed` mengatur validasi. Pilihan `smart`, `onSave`, dan `always` mengatur waktu pemeriksaan.
- **Convert to Go** membuka kode di editor sebelah. Konversi mencakup array, struct, prosedur, fungsi, parameter `in/out`, serta pembagian riil dan bulat. Instruksi yang belum dikenali muncul sebagai komentar `// TODO:`.

### Catatan penggunaan

- Saran kata bawaan VS Code atau ekstensi lain masih dapat muncul dalam mode Exam.
- Enter setelah penutup komentar `F.S.` yang memuat URL atau kutipan dapat menyisakan satu spasi ekstra.
