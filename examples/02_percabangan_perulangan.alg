program Cek_Bilangan
{Contoh percabangan dan perulangan gaya Alpro 1 Tel-U}
kamus
    n, i, x, jumlahGenap : integer
algoritma
    repeat
        input(n)
    until n > 0

    jumlahGenap <- 0
    for i <- 1 to n do
        input(x)
        if x mod 2 == 0 and x > 0 then
            jumlahGenap <- jumlahGenap + 1
        else if x < 0 then
            output("negatif")
        else
            output("ganjil")
        endif
    endfor

    while jumlahGenap > 0 do
        output(jumlahGenap)
        jumlahGenap <- jumlahGenap - 1
    endwhile
endprogram
