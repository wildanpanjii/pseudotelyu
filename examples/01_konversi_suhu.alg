program Konversi_Suhu
{Menghitung konversi suhu dari Celcius ke Reamur, Fahrenheit, dan Kelvin}
kamus
    constant OFFSET_KELVIN : real = 273.15
    celcius, reamur, fahrenheit, kelvin : real
algoritma
    input(celcius)
    reamur <- celcius * 4.0 / 5.0
    fahrenheit <- (celcius * 9.0 / 5.0) + 32.0
    kelvin <- celcius + OFFSET_KELVIN
    output(reamur, fahrenheit, kelvin)
endprogram
