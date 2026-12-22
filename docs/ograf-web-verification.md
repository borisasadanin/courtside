# OGraf kamera – webbverifiering

## #399 Sommar

Sommartemat ingår i katalog, manifest, exempel och grafikpaket. `npm run build` och `node tests/ograf-themes.mjs` i `web/` passerade i Chromium och WebKit: nio teman, 320 och 1280 px, hörn, stor tavla och högerpanel, sponsor/utan sponsor, långa namn, tresiffriga poäng i högerpanelen och minskad rörelse. Fysisk provmiljö och manuell visuell granskning återstår.

## Spelarprovet med kamerastyrd HLS

`node web/tests/ograf-hls.mjs --camera` använder lokalt skapad HLS och syntetiska API-svar. Provet omfattar frusen livebild, ett riktat stopp, timeout, femsekundersspärr efter start, paus och spolning i repris samt tio sekunders slutbild. [OGraf-protokollet](ograf-kamera-verifiering.md) beskriver vilka steg hela sändningskedjan fortfarande behöver verifiera.
