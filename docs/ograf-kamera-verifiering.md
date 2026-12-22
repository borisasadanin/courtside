# OGraf från kamera · verifiering av #393

Courtside-arbetskopian bygger vidare på `ograf-fas-1-4` vid `d4be684`. Positivt resultat i tabellen gäller den angivna komponenten och provmiljön. GitHub-ärendena hålls öppna för granskning av PR:n och för återstående acceptansprov.

| Ärende | Genomfört och provat | Återstår |
| --- | --- | --- |
| #394 | Gemensam bildtid, matchtid, prioritetsordning och provsekvens i [OGraf-handledningen](ograf.md). Flödet har provats i delar med syntetisk bild och händelser. | Kör hela sekvensen med samma match i hall. |
| #395 | Versionsmärkt datakontrakt, validering, stopp, idempotenta id:n och tester i API. | Kontrollera samspel med verklig kamera. |
| #396 | Beständig matchhistorik, isolering mellan matcher, äldre läsning och radering. Samtidighetsprov i en serverprocess. | Delad skrivsamordning om installationen kör flera skrivande API-instanser. |
| #397 | Visningsgräns, riktat stopp, dubletter och spolning provade, inklusive fördröjd lokal HLS. | Samma prov med fysisk kamera och varierande tittarfördröjning. |
| #398 | Provgränser 2 s och 1 s, noll poäng och oanvändbar klocka i regeltester. | Mät läsfel, kontakttapp och stabil återkomst i hall. |
| #399 | Sommar i gemensam katalog och tre format. Nio teman körda i Chromium och WebKit vid 320 och 1 280 px. | Läsbarhet på fysisk mobil med verkliga lag och grafik. |
| #400 | [Pi-kontrakt och rollgräns](ograf-pi.md). Fysisk Pi med avläsare kontrollerad via etablerad SSH. | Samordna privat Pi-program, provisionering och matchens styrbehörighet. |
| #401 | QR-flöde, val och glömmande i inställningarna samt säker lokal lagring. Simulatorprov av parkopplingslagret. | QR och återanslutning med verkligt provisionerade enheter. |
| #402 | HTTPS-klient med verifierade svar. Tillfällig loopback på fysisk Pi verifierade TLS och signerat svar. | Prova Pi-wifi på iPhone med video över mobildata. |
| #403 | BLE-klient, GATT-kontrakt och typkontroll. | Starta godkänd GATT-tjänst i Pi-projektets provmiljö. Prova radio, tillstånd och hall-wifi på iPhone. |
| #404 | Monoton tidssynk, osäkerhet, fördröjning, drift, omstart och transportbyte i Swift-prov. | Mät faktisk bildtid och verifiera driftantagandet 100 ppm. |
| #405 | Gemensam mottagare, filtrering av äldre prov och reservväg i kameravyn. Simulerade transportbyten. | Verkligt wifi/BLE-byte och fortsatt video. |
| #406 | Huvudfotografen binds till autentiserad kamera och signerad Pi-utmaning. Två kameror provade med testnycklar. Nytt bevis krävs efter serveromstart. | Anspråk och återanslutning med två fysiska kameror. Matchens tidsbas måste vara densamma efter Pi-avbrott. |
| #407 | 57 grafikankare följde bildens PTS via syntetiska simulatorbilder, VideoToolbox, HaishinKit, lokal RTMP, FFmpeg/HLS och serverns parser. Separat HLS-prov med AAC gav 30 av 30 bildankare. | Mät bildtid, ljudsynk och prestanda med fysisk iPhone i avskild miljö. |
| #408 | PTS-mappning, H.264-adapter och RTMP-utgång är inkopplade bakom ett byggval som är av som förval. Ogiltig klockmappning ger osynkad metadata. | Verifiera kodlast, energiförbrukning, ljudsynk och återhämtning vid kodfel eller förändrad bandbredd på enhet före aktivering. |
| #409 | Kamera och server använder signerad roll, matchens tidsbas samt synkat bildankare och giltig ställning. Riktat stopp, dubletter, försenade övergångar och serveromstart är provade lokalt. | Mät gränsen 10 s mellan bildankare och visningskommando i en avskild fysisk sändning. |
| #410 | Samma matchhistorik för live, repris och två kameror i lokalt API-prov. Pollning utan nya segment får också nya händelser. | Två samtidiga fysiska kameror och sparad repris från båda. |
| #411 | Spelaren använder metadataankare från den aktuella bildens HLS-segment. | Matchsynk när fysikaliskt olika kameror byter plats i spelaren. |
| #412 | Monoton deadline döljer grafiken på frusen livebild även när stopp saknas. Repris följer videotid. Prov i lokal HLS. | Faktiskt tappat kameranät och tittarnät i samma prov. |
| #413 | Appens lokala manifest lagrar avläsningar, bortfall, bekräftade kommandon och matchövergångar med bildposition när den finns. Äldre manifest läses i simulatorprov. Tidssynkade avläsningar följer med uppladdningen. | Jämför fysisk originalfilm och återuppladdad film efter omstart. |
| #414 | Ersättningsjobbet läser matchtid och poäng från telefonens positionsbundna logg om videon saknar inbäddade ankare. Ett komplett lokalt ersättningsprov med omkodad syntetisk video visade de sparade poängen på rätt tidsankare i uppspelningen. | Jämför full fysisk match före och efter filmbyte, inklusive faktiska luckor. |
| #415 | Paus, timeout, återupptagning och första bild är kopplade till appens bildankare och verifieras av servern. Uttryckligt matchslut följer stoppsignalen. API-prov täcker fördröjda ankare och dubletter. | Mät övergångar vid ojämn verklig uppladdning. Om grafikens verifiering inte hinner klart prioriteras videostopp. |
| #416 | Spelaren använder säkra poäng från samma match omkring övergången. Syntetiska pauser och slut. | Prov vid skymd eller felvisande tavla. |
| #417 | Bildstabilisering flyttad till inställningar med befintlig lagring. Stabiliseringsmodell provad i simulator. | Fysisk kamera utan stöd och byte av objektiv under inspelning. |
| #418 | Separata val och tider för stor tavla och panel. Fem sekunders förval och sparade val testade. | Prov med grafikkontroller on-air. |
| #419 | Opt-in vid start för schemamatch med sparad Pi. Aktivering och tema sparas för matchen. Kameran begär och verifierar Pi-rollen separat innan kommandon öppnas. | Provisionerad Pi och två fysiska kameror från matchstart. |
| #420 | Klubbens val eller sparat, godkänt tema följer kamerans startanrop när provbygget är aktiverat. Ett borttaget tema får omförsök med klubbval. Katalog och avstängt förval är provade i simulator. | Bekräfta att första temat ligger kvar mellan två fysiska kameror och ersättningsfilm. |
| #421 | Sändningsvyn visar Pi-status och serverbekräftad roll. Appen upprepar signerad utmaning vid ändrad Pi-tidsbas och regelbundet under provet. | Fysisk radio och två provisionerade kameror. Pi-omstart som byter tidsbas spärrar styrning tills en säker mappning finns. |
| #422 | Verifierad roll, färskt bildankare och API för visa eller stäng är inkopplade. Nedräkning följer serverkvittot. Borttappat stopp förlänger inte visningen. | Prova knapptryck till fördröjd tittare med verkligt nätbortfall. |
| #423 | Två knappar längs sändningsvyns vänsterkant, med enbart stäng under en aktiv manuell visning. Knapparna förutsätter verifierad roll och giltig bildtid. | Prova placering, synlighet och åtkomst på fysisk iPhone i liggande läge. |
| #424 | Sändningsvyn sparar Pi-läsning och bortfall, kvitterade kommandon och matchövergångar med monotontid och tillgänglig lokal bildposition. | Följ samma logg från match genom omstart, uppladdning och uppspelad ersättningsfilm. |
| #425 | En väljare prioriterar paus, manuellt val och liten tavla. Äldre matchs formval bevaras. | Kör integrerat med fysisk källa. |
| #426 | Liten och stor tavla tonas via samma grafikelement. Minskad rörelse slår av övergången. | Visuell kontroll i fysisk Safari. |
| #427 | Panelen glider in uppifrån och ut nedåt. Videons panelkolumn går till 14 %. | Fysisk mobil och liggande helskärm under flera växlingar. |
| #428 | PAUS och TIMEOUT använder säkra poäng från samma match. Pausläge och paussegment kan läsa sparade ankare, även om Pi:n är tyst eller tittaren kommer sent. | Läsbarhet och verkligt uppehåll på fysisk mobil, inklusive efter pausreklam. |
| #429 | Sponsorklipp avbryter manuell visning och döljer tavlan. Regeln väntar fem sekunder från första återupptagna matchbild. Reklam och avbruten exponering provade lokalt. | Kontrollera att samma ordning håller när spelet återupptas under ett verkligt klipp. |
| #430 | SLUTRESULTAT med stor tavla. Explicit bekräftelse i kameran förs till servern. Säker och osäker ställning provade. | Läsbarhet med alla teman och verkliga lagnamn på fysisk mobil. |
| #431 | I lokal HLS avslutades uppspelningen på sista matchbilden innan tiosekunderstimern började. API:t behåller avslutad spellista efter insamlingsstopp. | Sammanhängande fysisk live, inklusive sent segment, ljud och riktiga slutklipp. |
| #432 | Repris använder samma händelseformat och bildankare. Tio sekunders slutbild provad i lokal HLS. Ersättningsjobbet sparar bildankare och poäng från den uppladdade telefonfilmen. | Kör om samma paus- och slutsekvens efter ett fullständigt fysiskt filmbyte. |
| #433 | Webbkommandot är spärrat för kamerastyrda matcher, även genom direkt API. Admin och äldre filmer omfattas av regressionsprov. | Samlat prov tillsammans med fysisk kamera. |
| #434 | Automatisk Platinum-behörighet. Lag före klubb. Direkt tilldelning i annat paket spärras. | Prov med testavtal i införandemiljön. |
| #435 | Äldre paket normaliseras vid läsning. Test av omstart, avstängning, lagbehörighet och konflikt. | Granska avtal före senare införandebeslut. |
| #436 | Sponsoradmin visar automatiskt vald Platinum-sponsor och förhandsvisning. | Läsbarhet och arbetsflöde på fysisk iPhone. |
| #437 | Samma aktuella sponsorurval används i live och repris, även för särskilt bekräftat slut. | Prova på fysisk mobil med felaktig logotyp och byte mellan samtliga format. |
| #438 | Synlig logotyp kontrollerad i litet, stort och panelformat via lokal HLS. Reklam avbryter sammanhängande tid före statistik-POST. Mätarproven täcker även 6 + 4 s över formatbyte. | Bekräfta animation, läsbarhet och statistik över samma formatbyten på fysisk mobil. |
| #439 | Frusen livebild, saknat och riktat stopp, timeout, repris och statistik provade med syntetisk HLS och lokala API-svar. | Kontrollerat tapp av kameranät och tittarnät under samma fysiska sändning. |
| #440 | Tilldelning till en av två kameror, avbrott, omstart och transportbyte provade med lokala testdubblar. | Två fysiska iPhones, iOS-godkännanden och riktig hall för radioräckvidd och måltider. |
| #441 | Syntetisk kamera till RTMP och HLS. API jämför delad historik för live, repris och ersättningsankare. Spelaren provad i lokal HLS. | Kör samma fullständiga match från fysisk kamera via fördröjd live till egen och ersatt repris. |
| #442 | Nio teman, fiktivt Platinum-urval, faktisk synlig logotyp och statistik-POST provade lokalt. | Samlad kontroll i hall av läsbarhet, alla format och statistik. |
| #443 | Det här protokollet och [fotografens och klubbens handledning](ograf.md). | Slutför återstående acceptansprov före separat införandebeslut. |

## Prov i den senaste omgången

- API- och webbbyggen passerade. Alla 1 201 API-tester passerade, inklusive telefonens fullständiga ersättningsjobb med syntetisk inspelning och avläsning av matchtid och poäng i ersättningsfilmen.
- Webbens OGraf- och temaprov passerade i Chromium och WebKit. Äldre hörn- och panelplacering hade högst en bildrutas extra avvikelse vid de uppmätta tidpunkterna. Lokal HLS i Chrome provade frusen bild, riktat stopp, timeout, spolning, slutbild och Platinum-exponering.
- Samma HLS-prov passerade med den publika tidslinjen från de lokalt körda kommando- och scoreboard-rutterna. Sätt `COURTSIDE_OGRAF_TEST_TIMELINE_FILE` till samma tillfälliga sökväg när `npm test --prefix api -- src/__tests__/ograf-camera-routes.test.ts` och `node web/tests/ograf-hls.mjs --camera` körs i den ordningen, efter webbbygget.
- Den fullständiga iOS-sviten i simulator körde 179 tester med 175 godkända och fyra överhoppade. Sju riktade prov omkördes efter den sista iOS-ändringen. Det separata RTMP-provet gav 57 ankare med rätt poäng och bildtid.
- Den här omgången använde simulator, kod, lokal loopback, testdubblar och syntetisk video. Ingen fysisk utrustning var ansluten. Det tidigare Pi-loopbackprovet i #402 kördes före den här omgången.

## Återstående acceptansprov

1. Provisionera HTTPS och BLE i Pi-projektets avskilda provmiljö. Prova lokal nätverksåtkomst och Bluetooth på två iPhones. Mät 20 meters räckvidd, återanslutning och bildsynk.
2. Prova en fysisk telefon mot en avskild mottagare med provbygget enligt [bildkontraktet](ograf-capture-contract.md). Jämför bild och ljud genom RTMP och HLS. Mät kodarens belastning och återhämtning vid bandbreddstapp, Pi-omstart och byte av huvudkamera.
3. Kör hela sekvensen från #394 i hall med fiktiva sponsoravtal. Jämför fördröjd live, originalrepris och faktisk ersättningsfilm, även vid tappat nät. Kontrollera slutbilden före slutreklam och att statistiken matchar den synliga logotypen.
4. Införandebeslut tas separat. Prova återställning enligt [handledningen](ograf.md) i avskild miljö. Under **Ytor** kan klubben tillfälligt stänga resultatsponsringen.
