# OGraf i Courtside

Införandeplan och provpunkter finns i [epic #338](https://github.com/borisasadanin/courtside/issues/338). Spelaren använder resultattavlans data från #329. Varken grafik eller poäng bränns in i videon. En match utan tidsstämplad data får ingen tavla.

## Kamerastyrda matcher · provsekvens för #393

Nya matcher får kamerastyrning genom en uttrycklig, sparad grafikversion per match. Första inspelningen låser versionen för alla kameror och filmdelar. Äldre filmer och matcher utan version använder de befintliga reglerna för placering och tiasekundersmarkeringar. En ersättningsfilm ärver versionen och grafikhändelserna från matchen.

I kamerans provbygge väljer fotografen Pi, tema och visningstider i inställningarna. Huvudfotografen får knapparna för stor tavla och högerpanel längs sändningsvyns vänsterkant när en verifierad bildtid finns. Under visning ersätts de av stängknappen. Välj **Bekräfta matchslut och stoppa** när matchen faktiskt är slut. Provbygget och den fysiska kontrollen beskrivs i [bildkontraktet](ograf-capture-contract.md).

Tidpunkten i matchen är den då bilden togs. En telefon kan till exempel filma vid sin monotona tid 40 s när matchens referenstid är 12 s. En fördröjd tittare kan nå den bilden vid sin lokala tid 200 s. Spelaren översätter matchens 12 s till rätt segment och position, även om en annan kamera eller en ersättningsfilm lägger samma bild vid en annan videotid. Serverns mottagningstid kan användas för felsökning. Vid frusen livebild används tittarens monotona tid för att avsluta en tidsbegränsad visning. Repris följer videons tid även när tittaren pausar eller spolar.

Vid varje tidpunkt väljer spelaren en tavla. Reklam döljer alla tavlor. Slutresultat och pauspanel har företräde framför manuell grafik. Manuell grafik ersätter den lilla tavlan. Paus, timeout och matchslut avslutar en manuell aktivering permanent. En transition får ta bort den gamla tavlan innan nästa visas.

| Matchtid i syntetiskt prov | Händelse | Förväntad grafik |
| --- | --- | --- |
| 0–12 s | Komplett synkad läsning, 0–0 och stoppad klocka | Liten tavla nere till vänster. |
| 12–14 s | Fotografen visar panelen i normalt 5 s och stänger vid 14 s | Endast panelen från 12 s. Liten tavla återkommer efter stoppet. |
| 18–23 s | Fotografen visar stor tavla. Stoppsignalen uteblir | Stor tavla upphör vid 23 s, även vid borttappat kameranät. |
| 26–29 s | Fotografen visar stor tavla. Periodpaus vid 29 s | PAUS från 29 s med de senaste säkra poängen från samma match. |
| 32–35 s | Sponsorklipp under uppehållet | Ingen tavla. PAUS kommer tillbaka vid 35 s. |
| 40–45 s | Matchbilden återkommer vid 40 s | Ingen tavla till 45 s. Därefter liten tavla om läsningen är säker. |
| 50–58 s | Timeout vid 50 s, reklam vid 53 s, spelet återupptas vid 56 s under klippet | TIMEOUT till 53 s. Ingen pauspanel återkommer när klippet upphör. Liten tavla tidigast 5 s efter den första återupptagna matchbilden. |
| 70 s | 0:00, avbrott eller ny period för förlängning | Inget slutresultat. Förlängningen fortsätter på samma tidslinje. |
| 95–105 s | Bekräftat matchslut med säker ställning | Tittaren får se sista matchbilden. Frys den i 10 s med SLUTRESULTAT, följt av eventuell slutreklam utan tavla. Utelämna slutgrafiken om ställningen är osäker. |

| Kompletterande prov | Förväntad grafik |
| --- | --- |
| Sen anslutning vid 20 s | Stor tavla har 3 s kvar. Ett sent stopp för panelen från 12 s påverkar den aldrig. |
| Livebilden fryser vid 20 s | Släck stor tavla 3 s senare enligt tittarens monotona tid. Återanslutning återaktiverar inte samma tavla. |
| Repris pausas vid 20 s, spolas till 15 s och sedan 23 s | Stor tavla finns kvar vid avsiktlig paus. Liten tavla vid 15 s och vid 23 s. |
| Senaste säkra avläsning vid 46 s, synken försvinner, stabila data från 49 s | Sluta räkna ned klockan direkt. Prova att dölja tavlan senast vid 48 s och visa den igen tidigast vid 50 s. |
| Kamerabyte vid 20 s, eller byte till telefonens inspelning | Samma aktivering har 3 s kvar när den nya bilden motsvarar matchtid 20 s. Vänta på säker mappning om den saknas. |

Fem sekunder är förvalet för varje manuell typ och för väntan efter första återupptagna matchbild. Slutbildens tio sekunder är beslutad tid. Högst två sekunders tolerans vid läsfel och en sekunds stabil återkomst är provvärden som ska mätas i hall. Noll poäng och en stoppad klocka är giltiga värden. Automatisk och exklusiv Platinum-sponsring följer aktuellt avtal även vid repris. Statistiken kräver minst tio sammanhängande synliga sekunder.

Under [verifiering av kamerastyrning](ograf-kamera-verifiering.md) finns status per ärende och kvarvarande prov för #393.

## Aktivera och återställa

1. Bygg webb och API från samma version. Behåll katalogen `web/modules` vid körning av API:t, som delar temakatalogen med webben.
2. Aktivera per installation med miljövariabeln `OGRAF_ENABLED=true` och starta om API:t. För separat webbhotell används i stället `ograf: true` i `web/runtime-config.js` på webbhotellet. Endast ett uttryckligt ja aktiverar visningen.
3. Ladda om spelarens sida. Gå till **Hantera → Grafik**. Förhandsvisningen ska fungera även när OGraf är avstängt i spelaren. Kontrollera grafik på en match med data både live och i repris.
4. Återställ med `OGRAF_ENABLED=false` och omstart, eller med `ograf: false` på separat webbhotell. Ladda om öppna sidor. Inga filmer behöver ändras. Vid paketfel under pågående visning återgår den berörda spelarsessionen automatiskt till ordinarie tavla. Gränsen är tre sekunder per laddningssteg och en halv sekund per grafikåtgärd.

## Klubbens val

Välj Standard eller ett av sju säsongsteman. Jul, Nyår, Påsk, Alla hjärtans dag, Vår, Höst och Halloween fungerar i hörnet, i högerpanelen och på den stora resultatskylten. [Se alla teman med fiktiva lag och sponsorer](ograf-teman.png).

Under **Hantera → Grafik** väljer du **Hela klubben** och sedan **Placering av resultattavlan**. Prova gärna med **320 px** och **Visa testsponsor**. Klicka på **Spara placering** för att använda valet i nya matcher. Inställningen gäller alla lag och är oberoende av temat.

- **Nere till vänster** är standard. Tavlan ligger ovanpå videon och flyttas upp när spelarreglagen annars skulle skymma den.
- **Högerpanel** ger tavlan 14 procent av spelarens bredd. Hela matchbilden visas i de återstående 86 procenten. På små skärmar används lagens kortnamn. Vid avbrott i resultatdata får videon hela bredden. Om grafikpaketet inte laddas visas reservtavlan nere till vänster.

Kamerabyten och repriser behåller matchens ursprungliga placering. Äldre inspelningar utan placeringsval använder hörntavlan. Den stora resultatskylten ersätter tillfälligt den valda tavlan och visas alltid nere till vänster. Normalt använder den 62 procent av bildens bredd. Storleken anpassas för långa lagnamn och små skärmar.

Under **Grafik** kan du välja klubb, lag eller sparad match. Prova bredden 320 px, med och utan en fiktiv sponsor. Spara temat separat från datumreglerna. Båda änddatumen räknas i klubbens tidszon. Lägg upp nya datum för påsken varje år. Två regler på samma nivå och för samma ägare får inte överlappa.

Vid start väljs första tillämpliga regel i följande ordning.

1. Matchens eget val
2. Lagets datumregel
3. Lagets ordinarie tema
4. Klubbens datumregel
5. Klubbens ordinarie tema
6. Standard

**Ärv** lämnar valet till nästa regel. **Standard** är ett uttryckligt val. Datumregler ändrar inte påbörjade matcher. Filmens första inspelning bestämmer tema och paketversion. En decemberrepris behåller alltså jultemat i april. Vid byte till telefonens inspelning bevaras stilen. Om det saknas tidsdata för de nya segmenten visas ingen tavla förrän sådana data finns.

## Stor resultatskylt

1. Öppna **Hantera → Grafik**. Kryssa i **Stor resultatskylt** i förhandsvisningen för att se hela lagnamnen, poängen, perioden och matchklockan. Prova även **Visa testsponsor**. Inget av dessa två val skickas till tittarna.
2. Välj **Hela klubben** i **Gäller för**. Under **Stor resultatskylt** finns två sätt att visa skylten.
   - **Visa vid varje periodstart** sparar en klubbinställning direkt. Den är från början avstängd och gäller nya matcher. Skylten visas vid det första kända periodnumret och när tavlan rapporterar en ny period, även förlängning. Om hallen byter period innan spelet börjar visas skylten då.
   - **Visa i sändningen · 10 s** lägger in skylten direkt på den valda sändningens senaste segment med aktuella poäng. Välj rätt sändning när flera lag spelar. Om en match precis har startat, välj **Uppdatera listan**. Det manuella valet fungerar oavsett om automatiken är på.
3. Tittarna ser skylten i tio sekunder av videon i stället för den vanliga tavlan. Därefter återgår grafiken till den valda placeringen. Det krävs läsbara poäng för båda lagen. Skylten använder samma resultatsponsor som den vanliga tavlan, om en sådan är tilldelad.

Den stora skyltens motiv har diskreta animationer. De stannar vid paus, spolning och buffring. Med minskad rörelse aktiverad i enheten visas en stillbild. Hörntavlan behåller sitt fasta motiv.

Tidpunkten följer filmen vid paus, spolning och ordinarie HLS-repris. En markering hör till sitt videosegment och flyttas inte till nya segment om filmen ersätts med en telefoninspelning utan motsvarande poängdata.

## Sponsring

I #393 ingår ”Resultatet presenteras av …” automatiskt i Platinum, med aktiv sponsor och uppladdad logotyp. Under **Hantera → Sponsring** går det att förhandsvisa Klassisk eller Premium, accentfärg och tema. Resultatsponsringen kan tillfälligt slås av under **Ytor**. Profilen kan användas tillsammans med hörnloggan.

En lagsponsor har företräde framför klubbens sponsor. Både live och repris följer det aktuella avtalet i Courtside, det vill säga aktiv sponsor med rätt lag och paket och aktiverad yta. Sponsorn sparas aldrig i den historiska temainställningen. När ett avtal upphör ska klubben inaktivera det. Öppna spelare uppdaterar behörigheten var 30:e sekund. Vid fel tas raden bort. Förhandsvisning ger ingen exponering.

Rapporten skiljer på live och repris. En visning kräver tio sammanhängande synliga sekunder med laddad logotyp. Hörn och resultatrad räknas separat. Tittare dedupliceras i minnet per match och läge. En omstart kan därför ge en extra räknad tittare.

## Paket och tester

Använd ett fristående, granskat paket i `web/graphics/scoreboard/<version>/`. Registrera nya versioner i `web/modules/graphic-catalog.js`. Behåll publicerade versioner vid bygge så att gamla filmer fortsatt fungerar. Administratören får välja data och teman. Endast kod som följer med distributionen kan köras. För att prova enbart grafiken i [OGraf Devtool](https://github.com/SuperFlyTV/ograf-devtool), öppna katalogen från källträdet och använd dess exempel.

Kör från repots rot med Node 22 eller senare.

```sh
npm run build
npm test
(cd web && npx playwright install chromium webkit)
npm run test:ograf --prefix web
(cd web && node tests/ograf-themes.mjs)
node web/tests/ograf-hls.mjs
node web/tests/ograf-hls.mjs --rail
```

Temaprovet kontrollerar alla tre formaten vid 320 och 1 280 pixlar i Chromium och WebKit. Lägg till `--refresh-gallery` i det provet för att spara en ny bildöversikt. HLS-provet körs med hörntavla respektive högerpanel och kräver Google Chrome och FFmpeg med libx264. Det genererar själv en 30 fps-film och sju tvåsekunderssegment. Ingen klubb eller extern inloggning behövs. [Referensbilden](ograf-reference.png) visar den befintliga tavlan vid 320 px. För att återskapa den, kör HLS-provet med `--refresh-reference`.

| Prov | Förväntat resultat |
| --- | --- |
| Fast videotid vid 0, 1, 1,25 och 1,6 sekunder | 0–8 vid start och 2–8 från sekund 1. Klockan går från 1:01 via 1:00 och 59.7 till stopp vid 59.5. |
| 2, 2,4 och 7,6 sekunder | Period 3, sedan dold osynkad klocka, sedan helt dold tavla. |
| Utökad spelare i 375 × 812 och 812 × 375 | Spelaren fyller fönstret och tavlan ryms i båda lägena. |
| Simulerat nätavbrott utan HLS.js vid 12,5 sekunder | En hämtning av spellistan misslyckas. Tavlan förblir dold tills nästa hämtning kopplar siffrorna till rätt segment. Då visas en enda tavla med 6–8. |
| HLS med växande spellista | 4, 6 och 7 segment. Kontrollera bakåt och framåt medan videon är pausad. |
| HLS vid 1, 3, 5, 7, 9 och 11 sekunder | 2, 4, 6, 8, 10 och 12 poäng. Högst en bildrutas extra avvikelse jämfört med ordinarie tavla. |

Proven använder syntetiska lag och simulerade API-svar i webbläsaren. Kontrollera även Safari på fysisk iPhone med växande HLS, rotation, VoiceOver, skärmens kanter och återgång från helskärm enligt #354. Hallprov, verklig driftsättning och släppbeslut hör till fas 5.
