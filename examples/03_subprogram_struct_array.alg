constant NMAX : integer = 100

type Mhs <
    nama : string
    nim : integer
    ipk : real
>

type tabMhs : array [0..NMAX-1] of Mhs

procedure tukar(in/out a, b : integer)
{I.S. a dan b terdefinisi
 F.S. nilai a dan b tertukar}
kamus
    temp : integer
algoritma
    temp <- a
    a <- b
    b <- temp
endprocedure

function cariIndex(T : tabMhs, n : integer, targetNim : integer) -> integer
kamus
    i, found : integer
algoritma
    i <- 0
    found <- -1
    while i < n and found == -1 do
        if T[i].nim == targetNim then
            found <- i
        endif
        i <- i + 1
    endwhile
    return found
endfunction

program Data_Mahasiswa
kamus
    daftar : tabMhs
    n, x, y, pos : integer
algoritma
    input(n, x, y)
    tukar(x, y)
    pos <- cariIndex(daftar, n, x)
    Tampilkan ringkasan akhir ke layar
    output(x, y, pos)
endprogram
