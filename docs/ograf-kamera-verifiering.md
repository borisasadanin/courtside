# OGraf från kamera · verifiering av #393

Courtside-arbetskopian bygger vidare på `ograf-fas-1-4` vid `d4be684`. Basen innehåller #254, #303 och #304. Positivt resultat i tabellen gäller den angivna komponenten och provmiljön. GitHub-ärendena hålls öppna för granskning av PR:n och för återstående acceptansprov.

| Ärende | Genomfört och provat | Återstår |
| --- | --- | --- |
| #394 | Gemensam bildtid, matchtid, prioritetsordning och provsekvens i [OGraf-handledningen](ograf.md). | Utföra hela provsekvensen med det integrerade flödet. |
| #395 | Versionsmärkt datakontrakt, validering, stopp, idempotenta id:n och tester i API. | Kontrollera samspel med verklig kamera. |
| #396 | Beständig matchhistorik, isolering mellan matcher, äldre läsning och radering. Samtidighetsprov i en serverprocess. | Delad skrivsamordning om installationen kör flera skrivande API-instanser. |
| #397 | Videotidsväljare provad med visningsgräns, dubletter, riktade stopp och spolning. | Prov med fysiska kamerans händelser. |
| #398 | Provgränser 2 s och 1 s, noll poäng och oanvändbar klocka i regeltester. | Mät läsfel, kontakttapp och stabil återkomst i hall. |
| #399 | Sommar i gemensam katalog och tre format. Nio teman körda i Chromium och WebKit vid 320 och 1 280 px. | Läsbarhet på fysisk mobil med verkliga lag och grafik. |
| #400 | [Pi-kontrakt och rollgräns](ograf-pi.md). Fysisk Pi med avläsare kontrollerad via etablerad SSH. | Samordna privat Pi-program, provisionering och matchens styrbehörighet. |
| #401 | QR-flöde, val och glömmande i inställningarna samt säker lokal lagring. Simulatorprov av parkopplingslagret. | QR och återanslutning med verkligt provisionerade enheter. |
| #402 | HTTPS-klient med verifierade svar. Tillfällig loopback på fysisk Pi verifierade TLS och signerat svar. | Prova Pi-wifi på iPhone med video över mobildata. |
| #403 | BLE-klient, GATT-kontrakt och typkontroll. | Starta godkänd GATT-tjänst i Pi-projektets provmiljö. Prova radio, tillstånd och hall-wifi på iPhone. |
| #404 | Monoton tidssynk, osäkerhet, fördröjning, drift, omstart och transportbyte i Swift-prov. | Mät faktisk bildtid och verifiera driftantagandet 100 ppm. |
| #405 | Gemensam mottagare, filtrering av äldre prov och reservväg i kameravyn. Simulerade transportbyten. | Verkligt wifi/BLE-byte och fortsatt video. |
| #406 | Beständigt serveranspråk kopplat till autentiserad kamera, kamerastyrd match och verifierat svar från provisionerad Pi. Engångsutmaningen är provad med genererade nycklar. | Verifiera anspråk och återanslutning med två fysiska kameror. |
| #407 | 30 av 30 Swift-genererade bildankare lästa i tre lokalt remuxade HLS-segment med AAC. Kör `bash camera/test-ograf-sei.sh` efter API-bygget. | Samma mätning genom fysisk iPhone och godkänd, avskild RTMP-/HLS-mottagare. |
| #408 | SEI-kodare och serverns avkodning av poäng, synk och bildankare. | Mata in provad metadata på komprimerade bilder i den faktiska strömmen. |
| #409 | Auktoriserad serverroute, matchbunden validering och krav på synkat videoankare för visning. | Prova fördröjningsgränsen 10 s samt klient-/serverflödet med verkliga bildtider. |
| #410 | Samma matchhistorik för live och repris och vid byte av inspelningskedja. API-prov för pollning utan nya segment. | Två samtidiga fysiska kameror och sparad repris från båda. |
| #411 | Spelaren använder metadataankare från den aktuella bildens HLS-segment. | Matchsynk när fysikaliskt olika kameror byter plats i spelaren. |
| #412 | Monoton deadline för live utanför videoklockan. Repris följer videotid. | Prova vid bortfall och återanslutning i faktisk sändning. |
| #413 | Manifestet sparar tidsstämplade avläsningar, osäkerhet, bortfall och grafikhändelser. Äldre manifest kan läsas. | Upprepa inspelning med omstart och faktisk uppspelad ersättningsfilm. |
| #414 | Ankare baserat på explicit del och bildposition; sammanblandade eller saknade segment hoppas över. Vid byte av video sparas tillgängliga ankare före spellistan. | Fullt filmbyte med verklig Pi, grafikhändelser och synkroniserad kamerafilm. |
| #415 | Paus, timeout, återstart, första bild och uttryckligen bekräftat slut kan sparas på matchtid via den verifierade kamerans route. | Koppla kamerans verkliga övergångar till matchtiden i videon. |
| #416 | Spelaren använder säkra poäng från samma match omkring övergången. Syntetiska pauser och slut. | Prov vid skymd eller felvisande tavla. |
| #417 | Bildstabilisering flyttad till inställningar med befintlig lagring. Stabiliseringsmodell provad i simulator. | Fysisk kamera utan stöd och byte av objektiv under inspelning. |
| #418 | Separata val och tider för stor tavla och panel. Fem sekunders förval och sparade val testade. | Prov med grafikkontroller on-air. |
| #419 | Kamerakatalog och låst val för första kamerastart, per match och inspelning. | Koppla godkänt Pi-anspråk till matchstart med verklig kamera. |
| #420 | Kameraappen läser katalogen och sparar explicit tema eller klubbens val. | Skicka matchens temaval i aktiveringsflödet när Pi-bunden start är verifierad. |
| #421 | Diskret Pi-status i sändningsvyn och serverbekräftad roll i uttryckligen kamerastyrda strömmar. | Prova rollbeskedet med verkligt provisionerad Pi och två telefoner. |
| #422 | Kommandotillstånd med monotontid, bekräftad sluttid och riktat stopp. | Anslut servertransport när det finns verifierad roll och matchtidsmappning. |
| #423 | Två tillgänglighetsmärkta kontroller och endast stängknapp under visning i komponenten. | Montera kontroller i verklig sändningsvy när #422 kan aktiveras. Prova placering i liggande. |
| #424 | Sändningsvyn loggar faktiska verifierade Pi-avläsningar och bortfall till lokal inspelning. | Logga verkliga kommandon och övergångar när de körs via appen. |
| #425 | En väljare prioriterar paus, manuellt val och liten tavla. Äldre matchs formval bevaras. | Kör integrerat med fysisk källa. |
| #426 | Liten och stor tavla tonas via samma grafikelement. Minskad rörelse slår av övergången. | Visuell kontroll i fysisk Safari. |
| #427 | Panelen glider in uppifrån och ut nedåt. Videons panelkolumn går till 14 %. | Fysisk mobil och liggande helskärm under flera växlingar. |
| #428 | PAUS och TIMEOUT med poäng vid identifierad övergång och matchankare. | Hela faktiska uppehållet, även vid frusen bild och i paussegment utan ankare. |
| #429 | Sponsorklipp har företräde. Regelprov för fem sekunder efter första matchbild. | Kör verkliga pausklipp när spel återupptas under reklam. |
| #430 | Stor tavla med SLUTRESULTAT. Provdata täcker bekräftat slut och osäkra poäng. | Verifierad bekräftelse från sändningsflödet. |
| #431 | Spelaren kan hålla sista verifierade bilden i tio sekunder före slutreklam. | Fördröjd fysisk livevisning och slutreklam på samma tidslinje. |
| #432 | Repris använder samma händelseformat och ankare; slutbilden hanteras i webbspelaren. | End-to-end-ersättningsfilm med samma säkra bildankare. |
| #433 | Webbkommandot är spärrat för kamerastyrda matcher, även genom direkt API. Admin och äldre filmer omfattas av regressionsprov. | Samlat prov tillsammans med fysisk kamera. |
| #434 | Automatisk Platinum-behörighet. Lag före klubb. Direkt tilldelning i annat paket spärras. | Prov med testavtal i införandemiljön. |
| #435 | Äldre paket normaliseras vid läsning. Test av omstart, avstängning, lagbehörighet och konflikt. | Granska avtal före senare införandebeslut. |
| #436 | Sponsoradmin visar automatiskt vald Platinum-sponsor och förhandsvisning. | Läsbarhet och arbetsflöde på fysisk iPhone. |
| #437 | Samma aktuella sponsorurval används i live och repris, även för särskilt bekräftat slut. | Prova på fysisk mobil med felaktig logotyp och byte mellan samtliga format. |
| #438 | Mätarprov för 5 s, 6 + 4 s, dold rad, sponsorbyte och separata lägen. | Bekräfta bild för bild att det verkliga formatbytet mäter synlig tid korrekt. |
| #439 | Syntetiska fördröjda kommandon, borttappat stopp, frusen livebild och repris prövas utan extern sändning. | Sammanhängande prov med först växlande kameranät, sedan tittarnät. |
| #440 | Pi- och kamerakomponenter inventerade, och isolerade komponentprov med provdata. | Två fysiska iPhones, iOS-godkännanden och riktig hall för radioräckvidd och måltider. |
| #441 | Lokal HLS och syntetisk uppspelning samt separat mappningsprov för ersättningsfilm. | Samma verkliga match från fysisk kamera, via fördröjd live, till två versioner av reprisen. |
| #442 | Tematester, Platinum-urval med fiktiva avtal och mätarprov. | Samlad kontroll av fysisk läsbarhet, logotyp och statistik över alla lägen. |
| #443 | Det här protokollet och [fotografens och klubbens handledning](ograf.md). | Slutlig oberoende hantering av #440–#442 före separat införandebeslut. |

## Körda prov

- API-bygget passerade och hela API-sviten gav 1 193 godkända tester. Matchradering och inspelningsbyte ingick. Videons kontrollsegment utan metadata gav ingen resultattavla.
- Syntetisk HLS i Chrome passerade för frusen livebild, riktat stopp, timeout, spolning, femsekundersspärr och tio sekunders slutbild. De äldre hörn- och panelproven passerade med högst noll bildrutors extra avvikelse vid uppmätta tidpunkter. Webbens OGraf-test passerade i Chromium och WebKit.
- iOS-bygget för enhet passerade. Simulatorn körde 19 riktade tester med godkänt resultat. Två tester som föll i den fulla iOS-sviten, om nätavbrott respektive misslyckad första sparning, passerade vid riktad omkörning. En parkopplad fysisk iPhone 17 Pro identifierades. Enheten användes inte som sändare i dessa prov.
- På den fysiska Pi:n körde en temporär process ett loopback-prov med TLS och signerad läsning från den befintliga statusfilen. Tidsstämplad status fanns, medan aktiva siffror provades med testdata. Ingen radio- eller tjänstekonfiguration ändrades. Pi-prototypen finns i det separata privata projektområdet.

## Praktiska prov i ordning

1. Provisionera prova-enhetens HTTPS och BLE i det privata Pi-projektet utan ändringar på tjänsten som används i dag. Kontrollera lokal nätverksåtkomst och Bluetooth på iPhone. Prova den signerade läsningen från två telefoner via olika vägar. Mät verklig 20-metersräckvidd och synk.
2. Kör #407 från den fysiska telefonen till en avskild mottagare. Jämför varje ankarbytes bild med HLS inklusive ljud och ett kontrollklipp utan metadata. Integrera sedan bildvägen och styrningen i #408, #421–#424. Verifiera vilken kamera som tog Pi-rollen och vad som händer efter omstart och byte.
3. Kör #440–#442 med den fullständiga sekvensen från #394 och fiktiva sponsoravtal. Kontrollera första återupptagna bild, slutbildens tio sekunder före reklam, verklig ersättningsfilm och rapporten från samma prov.
4. Införandebeslut tas separat. OGraf går att återställa med befintlig aktiveringsinställning enligt [handledningen](ograf.md). Under **Ytor** kan klubben tillfälligt stänga resultatsponsringen. Testa återställning i avskild miljö inför varje eventuell övergång.
