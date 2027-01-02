# Spesifikasi Sintaks Baku Notasi Algoritmik Telkom University (Go Edition)

> **Acuan Tunggal (*Single Source of Truth*)** untuk **Orang 1** (Grammar & Snippets), **Orang 2** (Autocomplete, Hover, Linter & Go Converter), dan **Orang 3** (QA & Dokumentasi).
>
> Disusun berdasarkan PRD serta materi resmi LMS Telkom University: **CAK1BAB3 (Alpro 1, Week 01–16)** dan **CAK1IAB4 (Alpro 2, Week 01–12 & Latihan UTS/UAS)**.

---

## 1. Identitas Bahasa & Mode Validasi

- **Language ID:** `telu-pseudo`
- **Ekstensi File:** `.alg`
- **Mode Validasi (`teluPseudo.mode`):**
  - `strict` *(default)*: mewajibkan `endprogram`, arah parameter prosedur (`in`/`out`/`in/out`), tipe dasar baku (`integer`, `real`, `char`, `string`, `boolean`), blok ditutup eksplisit, serta variabel dideklarasikan di `kamus`. Penugasan menerima `<-`, `←`, maupun `=` (sesuai Modul 1, 2, dan 16).
  - `relaxed`: tidak mewajibkan `endprogram`, melonggarkan severitas tipe/deklarasi menjadi peringatan, serta menerima alias tipe berbahasa Indonesia dari Modul 2 Tabel 2-3 (`karakter` → `char`, `logikal` → `boolean`).

---

## 2. Struktur Program & Komentar

### Struktur Utama
```pseudo
program Nama_Program
{deskripsi singkat program}
kamus
    {deklarasi konstanta, tipe bentukan, variabel, dan forward subprogram}
algoritma
    {kumpulan instruksi}
endprogram
```

- **Nama Program:** satu token tanpa spasi (garis bawah `_` diperbolehkan, misal `Cetak_Barisan`).
- **Komentar:**
  - Kurung kurawal `{ ... }` (standar utama Tel-U, termasuk `{I.S. ... F.S. ...}` pada prosedur).
  - Blok `/* ... */` dan satu baris `// ...` (didukung untuk kenyamanan pengguna Go).
- **Padanan Go:**
```go
package main

import "fmt"

func main() {
    // deklarasi variabel & instruksi
}
```

---

## 3. Tipe Data, Deklarasi, Konstanta & Tipe Bentukan

### 3.1 Tipe Dasar
| Notasi Tel-U | Padanan Go | Catatan |
|---|---|---|
| `integer` | `int` | Bilangan bulat |
| `real` | `float64` | Bilangan riil / desimal |
| `char` | `rune` | Karakter tunggal dengan kutip tunggal `'a'` (beberapa slide juga memakai `byte`; alias `karakter` diterima di `relaxed`) |
| `string` | `string` | Teks dengan kutip ganda `"halo"`, panjang via `len(s)` |
| `boolean` | `bool` | Literal `true`, `false` (alias `logikal` diterima di `relaxed`) |

### 3.2 Deklarasi Variabel (di dalam `kamus`)
```pseudo
suhu : real
a1, a2, a3 : char
a : integer; b : real
```
Padanan Go: `var suhu float64`, `var a1, a2, a3 rune`.

### 3.3 Konstanta
```pseudo
constant PI : real = 3.14
constant NMAX : integer = 2021
const MARKER = "AKHIR"
```
*(Alias di slide/modul: `const nMax : integer = 37`, atau konstanta tanpa anotasi tipe seperti `const PI = 3.14159` pada Modul 2.3)*
Padanan Go: `const PI float64 = 3.14`, `const NMAX int = 2021`, `const MARKER = "AKHIR"`.

### 3.4 Tipe Bentukan (`type`)
1. **Type Alias:**
   ```pseudo
   type bilangan : integer
   ```
   Padanan Go: `type bilangan int`

2. **Struct / Record:**
   ```pseudo
   type lulusan <
       nama, nim : string
       semester : integer
       eprt, ipk : real
   >
   ```
   *(Varian satu baris: `type student < name, sid : string ; gpa : real >`)*
   Akses field menggunakan titik: `mhs.nama`, `t[i].ipk`.
   Padanan Go:
   ```go
   type lulusan struct {
       nama, nim string
       semester  int
       eprt, ipk float64
   }
   ```

3. **Array (1-based & 0-based):**
   ```pseudo
   arr : array [1..10] of integer
   type tabInt : array [0..NMAX-1] of integer
   type tabLulus : array [0..NMAX-1] of lulusan
   ```
   Padanan Go:
   - `var arr [10]int` *(catatan: indeks Go selalu 0-based)*
   - `type tabInt [NMAX]int`
   - `type tabLulus [NMAX]lulusan`

---

## 4. Operator & Prioritas

### 4.1 Penugasan (Assignment)
| Notasi Tel-U | Padanan Go | Catatan |
|---|---|---|
| `<-` (atau `←`, `=`) | `=` | `<-` adalah standar utama; `=` juga diterima pada `strict` & `relaxed` mengikuti Modul 1, 2, dan 16 |

### 4.2 Aritmetika & Bitwise
| Notasi Tel-U | Padanan Go | Catatan |
|---|---|---|
| `+`, `-`, `*` | `+`, `-`, `*` | Aritmetika dasar & unary `+/-` |
| `/` | `/` | Pembagian riil; di Go operand `int` perlu cast `float64(...)` |
| `div` | `/` | Pembagian bulat pada `int` (`71 div 21` = `3`) |
| `mod` | `%` | Sisa bagi (`71 mod 21` = `8`) |
| `^` | `math.Pow` | Pangkat di tabel prioritas Alpro 1 (`&^` tetap dipertahankan sebagai bitwise AND-NOT Go) |
| `<<`, `>>`, `&`, `\|`, `&^` | `<<`, `>>`, `&`, `\|`, `&^` | Operator bitwise |
| `integer(x)`, `real(x)`, `char(x)` | `int(x)`, `float64(x)`, `rune(x)` | Konversi tipe (casting) eksplisit, selain `int(x)` / `float64(x)` gaya Go |

### 4.3 Relasional & Logika
| Notasi Tel-U | Padanan Go | Catatan |
|---|---|---|
| `==` (atau `=` di kondisi) | `==` | Persamaan nilai |
| `!=` (alias `<>`) | `!=` | Pertidaksamaan |
| `<`, `<=`, `>`, `>=` | `<`, `<=`, `>`, `>=` | Perbandingan |
| `and` | `&&` | Logika DAN |
| `or` | `\|\|` | Logika ATAU |
| `not` | `!` | Negasi logika |

### 4.4 Urutan Prioritas Operator (Tertinggi ke Terendah)
1. `()`
2. `^`
3. Unary `+`, `-`
4. `*`, `/`, `mod`, `div`
5. Binary `+`, `-`
6. `<`, `<=`, `>`, `>=`, `==`, `!=`
7. `not`
8. `and`
9. `or`

---

## 5. Input / Output & Fungsi Bawaan

| Notasi Tel-U | Alias | Padanan Go |
|---|---|---|
| `input(x, y)` | `read`, `scan` | `fmt.Scan(&x, &y)` (otomatis memakai helper `fmt.Scanf("%c", ...)` bebas newline/CRLF untuk variabel `char`) |
| `output(x, y)` | `write`, `print` | `fmt.Println(x, y)` (otomatis `string(c)` untuk variabel bertipe `char`) |
| `len(s)` | — | `len(s)` |

---

## 6. Struktur Kontrol (Percabangan & Perulangan)

### 6.1 Percabangan (`if ... then ... else if ... else ... endif`)
```pseudo
if kondisi1 then
    aksi1
else if kondisi2 then
    aksi2
else
    aksi3
endif
```
*(Catatan: Alpro 1 & 2 menggunakan dua kata `else if`, bukan `elseif`.)*

Padanan Go:
```go
if kondisi1 {
    aksi1
} else if kondisi2 {
    aksi2
} else {
    aksi3
}
```

### 6.2 Pemilihan Kasus (`depend on ... end` / `endcase`)
Mendukung cabang multibaris maupun inline, multi-nilai dipisahkan koma, cabang alternatif `otherwise :` atau `default :`, serta penutup `end` (Modul 11 Tabel 11-1) maupun `endcase` (Modul 1.4):
```pseudo
depend on indeks
    'A' :
        batasA <- 100
        batasB <- 75
    'B', 'C' : output("Lulus")
    otherwise :
        batasA <- 50
        batasB <- 0
end
```
*(Bentuk dengan tanda kurung `depend on (ekspresi)` maupun tanpa spasi `depend on(ekspresi)`, cabang `default :`, serta penutup `endcase` juga didukung penuh. Nilai kasus dalam satu blok `depend on` harus unik.)*

Padanan Go (tanpa `break`/`continue`):
```go
switch indeks {
case 'A':
    batasA = 100
    batasB = 75
case 'B', 'C':
    fmt.Println("Lulus")
default:
    batasA = 50
    batasB = 0
}
```

### 6.3 Perulangan `for` (Inklusif)
```pseudo
for i <- init to end do
    aksi
endfor
```
Padanan Go:
```go
for i = init; i <= end; i++ {
    aksi
}
```

### 6.4 Perulangan `while` (Pre-test)
```pseudo
while kondisi do
    aksi
endwhile
```
Padanan Go:
```go
for kondisi {
    aksi
}
```

### 6.5 Perulangan `repeat ... until` (Post-test)
```pseudo
repeat
    aksi
until kondisi_berhenti
```
Padanan Go (tanpa `break`/`continue`, kompatibel dengan tipe boolean bentukan):
```go
for selesai := false; !selesai; {
    aksi
    if kondisi_berhenti {
        selesai = true
    }
}
```
*(Untuk `repeat` bersarang atau jika variabel `selesai` sudah dipakai pengguna, penanda otomatis menjadi `selesai1`, `selesai2`, dst.)*

---

## 7. Subprogram (`procedure` & `function`)

### 7.1 Procedure
```pseudo
procedure cekSama(in/out hasil : boolean, in a, b : string)
{I.S. terdefinisi dua string a dan b
 F.S. hasil bernilai true jika a sama dengan b, false jika tidak}
algoritma
    hasil <- a == b
endprocedure
```
- Mode parameter:
  - `in`: *pass by value* → `param T`
  - `out` / `in/out`: *pass by reference* → `param *T` (di dalam body `*param`, saat pemanggilan `&arg`)
- Padanan Go:
```go
func cekSama(hasil *bool, a, b string) {
    /* I.S. ... F.S. ... */
    *hasil = a == b
}
```

### 7.2 Function
```pseudo
function hitung(x, y : integer) -> integer
{mengembalikan nilai 2x + y - 5}
kamus
    hasil : integer
algoritma
    hasil <- 2*x + y - 5
    return hasil
endfunction
```
- Panah tipe kembali: `->` (ASCII) atau `→` (Unicode).
- Parameter fungsi bersifat `in` (*pass by value*), blok `kamus` lokal bersifat opsional jika tidak ada variabel lokal (misal fungsi rekursif).
- Padanan Go:
```go
func hitung(x, y int) int {
    var hasil int
    hasil = 2*x + y - 5
    return hasil
}
```

### 7.3 Deklarasi Forward Subprogram di `kamus`
Di soal ujian Alpro 2, subprogram pembantu sering dideklarasikan di dalam blok `kamus` pemanggilnya:
```pseudo
kamus
    procedure tukar(in/out a, b : integer)
    function maksimum(T : tabInt, N : integer) -> integer
```

---

## 8. Pasangan Blok Baku (Acuan Linter & Folding)

| Pembuka | Penutup | Keterangan |
|---|---|---|
| `program` | `endprogram` | Wajib di `strict` mode |
| `procedure` | `endprocedure` | Wajib ditutup |
| `function` | `endfunction` | Wajib ditutup |
| `if` | `endif` | Wajib ditutup |
| `depend on` | `end` / `endcase` | Wajib ditutup (cabang `<nilai>:` dan opsional `otherwise:` / `default:`) |
| `while` | `endwhile` | Wajib ditutup |
| `for` | `endfor` | Wajib ditutup |
| `repeat` | `until` | Diikuti `<kondisi>` |
