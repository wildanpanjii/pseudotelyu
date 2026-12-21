# Tel-U Pseudocode (Go Edition)

Ekstensi VS Code untuk Notasi Algoritmik gaya Telkom University (`.alg`) dengan dukungan pemetaan & konversi ke Go (Golang).

## Struktur Folder Tim

Untuk meminimalkan *merge conflict*, modul kerja dibagi sebagai berikut:

- `src/` — **Orang 2 (Core Extension & Go Converter)**: TypeScript providers (`CompletionItemProvider`, `HoverProvider`, `Diagnostics/Linter`) dan perintah `Convert to Go`.
- `syntaxes/`, `snippets/`, `language-configuration.json` — **Orang 1 (Grammar & Declarative)**: TextMate Grammar, konfigurasi bahasa, dan code snippets.
- `examples/`, `README.md`, `CHANGELOG.md` — **Orang 3 (QA, Dokumentasi & Rilis)**: Berkas uji `.alg`, dokumentasi, dan packaging `.vsix`.

## Menjalankan Secara Lokal

1. Jalankan `npm install`
2. Jalankan `npm run compile`
3. Buka folder ini di VS Code lalu tekan **`F5`** untuk menjalankan **Extension Development Host**.
4. Buat atau buka file berekstensi `.alg`.

## Aturan Git

- Dilarang push langsung ke `main` dan `dev`.
- Buat branch fitur dari `dev`: `feat/<nama-fitur>` atau `fix/<nama-bug>`.
- Gunakan format Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
