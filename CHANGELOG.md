# Changelog

Clubs run a released version, never the latest push. New platforms created on
courtside.apps.osaas.io get the newest release tag; an existing platform keeps
its version until its owner updates it: signed in on courtside.apps.osaas.io, a
platform with a newer release gets an **Uppdatera** button. It is refused while a
match is being broadcast, since the site is down for a few minutes during the rebuild.

**If a release goes wrong:** point the club's app back to the previous tag
(`api_git_ref` with Terraform, or the app's source ref in OSC) and it is rebuilt
from that. Recordings and settings stay in the club's storage and are not touched.

**Never go back past the first release with SportAlong once a team has chosen who
may watch it.** An older version does not know of private teams: it shows them on
the website and records their matches. Release a corrected version instead.

## Making a release

1. Set `version` in the root `package.json` to the new number. `/health` reports it.
2. Add a section below: what changed, in a few lines a team manager understands.
3. Commit, then tag that commit `vX.Y.Z` and push both: `git push origin master vX.Y.Z`.

From the moment the tag is pushed, new platforms get it (within five minutes).

## v0.15.0 — 2026-12-24

Privata lag och tittarappen SportAlong. Appen provas i liten skala och finns inte i App Store än.
Använder klubben inte SportAlong fungerar allt som tidigare.

- **Välj vem som får se laget.** På den nya sidan *Lag och tittare* väljer administratören eller lagledaren
  "Endast inbjudan" eller "Stängt" för ett lag. Laget döljs då på klubbens webb, även äldre filmer, och nya
  matcher spelas inte in. Valet går inte att ta tillbaka.
- **Bjud in tittare.** En länk eller QR-kod öppnar laget i SportAlong utan konto. Den har ett slutdatum och kan
  spärras.
- **Motståndaren ska ha sagt ja.** En match visas i SportAlong först när den är godkänd.
- **Lagledare får en egen kod** och når bara sina egna lag.
- **SportAlong godkänner klubben** innan någon kan titta i appen. Klubbens namn, adress, kontakt, version och
  funktioner skickas dit. Inga lag, matcher eller filmer.
- **Säkrare sändningar.** Privata sändningar får egna slumpade adresser. Uppdatera plattformen innan ni sänder
  ett privat lag.

## v0.14.0 — 2026-12-17

Matchen blir hel även när nätet försvinner (#255). Det här är plattformens och webbplatsens del. Inspelningen på
telefonen kräver också en ny version av kameraappen.

- **En match, en film.** Försvinner nätet eller stängs appen mitt i matchen blir delarna ändå en enda repris per
  kamera, med gemensamma höjdpunkter och ett resultat (#261, #264–#266).
- **Avbrott syns.** Tidslinjen i reprisen visar var det saknas bild och hur länge (#263, #270).
- **Inga tappade höjdpunkter.** Ett tryck på stjärnan som kommer fram sent klipps där det trycktes, och samma
  tryck ger aldrig två klipp. Pauser och resultat hamnar också på rätt tid (#267, #268).
- **Telefonens inspelning blir reprisen.** Kameran kan spela in på telefonen samtidigt som den sänder. Saknar
  sändningen bild, eller är inspelningen bättre, laddas den upp efter matchen. Reprisen och höjdpunkterna görs om
  med den, och delade länkar fortsätter fungera. Det kan ta några timmar. Den gamla reprisen raderas efter sju
  dagar (#258, #285, #288–#292).
- **Filma utan att sända.** En match som bara spelats in på telefonen blir en repris på rätt match. Fotografen kan
  svara på vilken match det var, eller sätta resultatet, även efteråt. Då flyttas reprisen, höjdpunkterna och
  motståndarens klipp dit. Ett nyare resultat från admin skrivs aldrig över (#298).
- **Läggs upp efteråt.** Markera en match som inte ska sändas, så ser tittarna "Matchen sänds inte live. Den läggs
  upp efter matchen." Slutar kameran sända men fortsätter spela in står det "Sändningen är avslutad. Hela matchen
  läggs upp efteråt." tills reprisen är klar, i högst 14 dagar (#300, #301).
- **Se vad som är på väg.** Admin ser vilka inspelningar som laddas upp från kamerorna, hur långt de har kommit
  och om något gick fel (#295).
- **Kopior utanför appen.** Inspelningen ligger bara i kameraappen. Under *Kameror* kan admin tillåta att en kamera
  sparar kopior utanför den. Det är avstängt från början (#283).
- **Borttaget är borttaget.** Tar ni bort en match eller ett klipp kan en telefon som skickar något senare inte ta
  tillbaka det (#267, #285).

## v0.13.1 — 2026-12-17

- **Tydlig "Logga ut"-knapp.** Uppe till höger finns nu en knapp med text i stället för en svag ikon. Den syns för
  både tittare och admin, så att man lätt kommer ut och kan logga in med en annan kod. Den tidigare knappen i
  *Hantera* är borttagen. Där det inte krävs kod för att titta står det "Logga in" (#328).

## v0.13.0 — 2026-11-29

Erbjudanden, kuponger och sponsorsidor (#202).

- **Erbjudanden till tittarna.** En sponsor kan ge ett tidsbegränsat erbjudande, till exempel "10 % på hela notan".
  Admin skriver text, rabattkod, länk, sluttid och när det kan hämtas: under matchen, matchdagen eller tills
  vidare. Under *Sponsring* öppnar man sponsorns kort (#203–#206, #214).
- **Kuponger.** Tittaren hämtar en kupong med QR-koden på en stor skärm eller med knappen i mobilen. Kupongen
  räknar ner till sluttiden och visas i butiken. Personalen löser in den i två steg, och den kan bara lösas in
  en gång. Ingen inloggning behövs, och kupongen innehåller inget om tittaren (#207–#211).
- **Dina kuponger.** Webbläsaren minns giltiga kuponger, så att de hittas i butiken även om fliken stängts (#212, #213).
- **I spelaren.** Erbjudandet visas medan sponsorns klipp spelas i pauserna och vid slutet, och på väntskärmen.
  En pekskärm får en knapp, och kupongen öppnas ovanpå spelaren medan matchen fortsätter. En stor skärm får en
  QR-kod. Knappen och QR-koden försvinner en halvtimme före sluttiden. Det fungerar också i repriser.
  QR-koden syns inte på en tv som får sändningen via AirPlay eller Chromecast (#216–#219).
- **Paket och tillägg.** Erbjudanden ingår i Platinum. Andra paket kan få ett tillägg: en gång (500 kr) eller
  en månad (1 000 kr). Klubben fakturerar själv; Courtside tar inte betalt (#204, #215).
- **Statistik per plats.** Rapporten visar hur många som öppnade, hämtade och löste in erbjudandet per plats,
  och en lista över kupongerna. En kupong sparas 24 timmar efter sluttiden och blir sedan en rad i
  sponsorstatistiken (#220–#222).
- **Sponsorsidan.** Varje sponsor har en egen sida med text om företaget, adress, öppettider, kontakt, bilder,
  klipp och erbjudandet. Admin fyller i den. Kupongen och sponsorernas loggor leder dit. Klippen på sidan räknas
  som platsen Sponsorsidan (#223–#230).

## v0.12.0 — 2026-11-27

- **Sponsorklipp i repriser.** Klippen som visas live visas nu också i reprisen, på samma platser:
  - vid start, när reprisen spelas från början,
  - i periodpauserna, när uppspelningen når dem (inte om man spolar förbi),
  - vid slutet.

  Klippen hämtas från dagens inställningar, så ett utbytt klipp syns direkt. Timeouter visar inga klipp (#167–#170).
- **"Hoppa över" efter 3 sekunder** i reprisen. Live går klippen fortfarande inte att hoppa över (#167).
- Inspelningen ändras inte. Ändringen gäller #87:s tidigare regel att klippen bara visas live.

## v0.11.0 — 2026-11-27

- **Sponsor på delade klipp.** När ytan "Delade klipp" är påslagen visar ett delat klipp sponsorns logga och "Klippet
  presenteras av …". Förhandsbilden i WhatsApp och iMessage får också loggan. Själva filmen ändras inte, och
  motståndarlagets klipp får aldrig någon sponsor (#158–#161).
- **Matchens MVP.** Efter matchen väljer ni ett klipp och ett tröjnummer under Hantera → Matcher. I Repriser och på
  klippet står "Matchens MVP: #12, presenteras av …". Bara tröjnummer, aldrig namn (#162–#164).
- Båda är avstängda tills ni slår på dem under Hantera → Sponsring → Ytor.

## v0.10.1 — 2026-11-27

- **Förhandsbild för matchlänkar på riktigt.** Bilden som syns när en matchlänk delas i WhatsApp eller iMessage gick
  inte att skapa på servern, så länkarna saknade bild. Nu ritas den, med huvudsponsorns logga om den ytan är påslagen
  (#195).

## v0.10.0 — 2026-11-27

- **Sponsorloggor på sidan.** Under Hantera → Sponsring → Ytor slår ni på var sponsorerna syns. Allt är avstängt
  tills ni slår på det, så sidan ser ut som förut (#146–#153):
  - **Hörnlogga:** huvudsponsorns logga uppe till höger i spelaren, live och i repris. Den döljs medan sponsorklippen
    spelas.
  - **Väntskärmen:** "Sändningen stöds av" under knappen "Jag är redo".
  - **Matchkortet:** "Med stöd av" och lagets huvudsponsor.
  - **Sidfoten:** klubbens sponsorer längst ned på sidan.
  - **Delningsbilden:** huvudsponsorns logga i bilden som syns när en matchlänk delas.
- **Paket.** Skapa egna paket och välj vilka ytor varje paket ger, till exempel Platinum, Guld och Silver (#154, #155).
- **Hörnloggan räknas i rapporten** när den har synts i 10 sekunder (#148).

## v0.9.1 — 2026-11-27

- **Sponsorrapport.** Under Hantera → Sponsring → Rapport väljer ni sponsor och säsong. Där ser ni hur många som sett
  sponsorns klipp per match, hur många som såg dem klart och hur många som hade ljud på. Rapporten kan skrivas ut eller
  sparas som PDF och lämnas till sponsorn (#138–#142).
- **Bara antal sparas.** Vilka tittare det var sparas aldrig, bara hur många (#139, #143).
- **Säsongen** börjar 1 augusti och kan ändras på rapportsidan (#141).
- **Inga startklipp efter en paus.** En tittare som kom in efter starten fick startklippen när matchen återupptogs
  efter en periodpaus. Nu spelas de bara när matchen faktiskt startar (#189).

## v0.9.0 — 2026-11-27

- **Sponsorer i stället för lösa klipp.** Under Hantera → Sponsring finns nu ett kort per sponsor med namn,
  logga, länk, paket (Platinum, Guld eller Silver) och vilka lag sponsorn gäller. Klippen ligger under sin
  sponsor och kan flyttas mellan sponsorer (#123–#134).
- **Befintliga klipp flyttas över av sig själva.** Varje klipp blir en egen sponsor med klippets namn, i
  paketet Guld. Klippen spelas som förut, och bannern visar sponsorns namn (#123, #130).
- **Ytor.** Klubben slår på och av var sponsorerna syns. I den här versionen finns bara sponsorklippen;
  loggorna kommer i nästa versioner och är avstängda tills klubben slår på dem (#134).
- Tittarna ser ingen skillnad.

## v0.8.2 — 2026-11-25

- **SLUT i stället för AVBRUTEN.** En match som avslutas i kameraappen står nu som "SLUT" på Live-sidan.
  "AVBRUTEN" visas bara när sändningen bröts, till exempel när kameran tappade kontakten och inte kom
  tillbaka (#183).
- **Ingen "0p" i kvalitetsväljaren.** Knappen visade "Auto (0p)". Nu visas en upplösning bara när den är
  känd, och knappen göms när det inte finns något att välja mellan (#182).

## v0.8.1 — 2026-11-23

- **Sponsorklippen bearbetas.** Uppladdade klipp blev "Fel" direkt efter "Väntar på bearbetning", oavsett
  format. Nu går de igenom. Om ett klipp ändå inte kan bearbetas står orsaken i klippets detaljer (#117).
- **Ta bort ett sponsorklipp.** Tryck på klippet: detaljerna öppnas under listan, och "Ta bort klippet"
  frågar en gång med Ja, ta bort och Avbryt, utan tidsgräns. Fungerar även på mobilen (#118).

## v0.8.0 — 2026-11-23

- **Sponsorklipp.** Under *Hantera → Sponsring* laddar klubben upp korta filmer, högst 200 MB, som kortas
  till 30 sekunder och görs om till 1080p. Bocka i var de ska visas: vid matchstart, i periodpaus 1–3, vid
  övertid och när matchen slutar. Totaltiden per paus syns, med en varning när klippen är längre än pausen.
  Tittarna ser klippen live under "*Laget* är sponsrat av:" och kan inte spola förbi dem. De som öppnar
  sidan mitt i en match ser inga startklipp, och repriserna innehåller inga klipp (#87).
- **Hoppa till live.** Knappen visas när man ligger mer än 10 sekunder efter, och att dra förloppsmätaren
  hela vägen till höger tar en till live.
- **Ljudet följer tittarens val.** Stänger webbläsaren av ljudet visas "Tryck för ljud" i stället för att
  ljudet bara försvinner. På skärmen "En basketmatch startar snart!" slår "Jag är redo – slå på ljud" på
  ljudet, och matchen öppnas av sig själv när den börjar.

## v0.7.8 — 2026-11-17

- **Rätt antal tittare.** Tittarsiffran kunde visa för många, till exempel två tittare när bara en person
  tittade, och stannade på ett fåtal när många tittade. Nu räknas varje öppen spelare för sig, och en tittare
  som stänger spelaren försvinner direkt ur siffran i stället för efter en minut (#85).

## v0.7.7 — 2026-11-11

- **Spolning i repriser fastnar inte.** Hade kameran tappat kontakten och kommit tillbaka mitt i en period kunde
  uppspelningen stanna för gott om man spolade förbi det stället, till exempel fram till period 4. Gäller även
  repriser som spelats in tidigare (#75).

## v0.7.6 — 2026-11-11

- **Inbjudan fyller i klubbens adress.** Länken i en kamerainbjudan bär bara klubbens adress, inte koden. Sidan
  /join öppnar kameraappen med adressen ifylld, och den inbjudna skriver in koden från inbjudan själv. Länken
  ensam kopplar alltså ingen kamera. Inbjudan visar också klubbens adress, för den som behöver skriva in den.
  Kräver kameraappen 1.6.0 för att adressen ska fyllas i.

## v0.7.5 — 2026-11-11

- **Helskärm på iPhone.** Helskärmsknappen i matchspelaren fungerar nu i Safari på iPhone. Där öppnas
  iPhonens egen videospelare i helskärm (#73).

## v0.7.4 — 2026-11-11

Bjud in kameror (#71).

- **Bjud in kamera.** Under *Hantera → Kameror* kan admin bjuda in någon annan att koppla sin egen iPhone, utan
  att stå bredvid. Admin skriver vems kamera det är och får en färdig inbjudan att kopiera och klistra in i
  WhatsApp, ett mejl eller ett sms, eller en QR-kod. Inbjudan kopplar en kamera och gäller i tre dagar. Den
  kan återkallas så länge den inte är använd (#67, #68).
- **Sidan för den inbjudna.** Länken går till courtside.apps.osaas.io/join, som visar hur man installerar appen
  och öppnar den kopplad till klubben, med koden som reserv. Nuvarande kameraapp fungerar utan uppdatering (#69).
- **Byt namn på en kamera.** En kamera från en inbjudan heter som inbjudan, och alla kameror kan döpas om.

## v0.7.3 — 2026-11-11

Kom igång med första kameran (#65).

- **Admin hamnar alltid i Hantera.** Den som loggar in med admin-koden, eller öppnar sidan igen som inloggad admin,
  kommer direkt till Hantera. En länk till ett klipp eller en match öppnar fortfarande det den pekar på (#62).
- **Guide för första kameran.** Saknar plattformen kamera öppnas en guide ovanpå Hantera: vad som behövs, hämta
  appen via TestFlight, koppla iPhonen och klart. Den märker själv när kameran är kopplad. *Gör det senare* skjuter
  upp den till nästa inloggning, och *Kameror → Visa guiden* öppnar den igen. Bara admin ser den (#63).
- **Guiden på samma iPhone.** Är guiden öppen på iPhonen som ska filma visas knappar i stället för QR-koder: en till
  installationssidan och en som öppnar kameraappen och kopplar den direkt (#64).

## v0.7.2 — 2026-11-11

Kameraappen går att hämta via TestFlight.

- **Hämta appen från Lägg till kamera.** Har telefonen inte kameraappen än, fäll ut *Har telefonen inte
  kameraappen än?* i dialogen. Där finns en QR-kod till courtside.apps.osaas.io/app, som visar hur man
  installerar appen via TestFlight och kopplar den
- Kameraappen heter just nu **Sports Camera – Eyevinn** i TestFlight

## v0.7.1 — 2026-11-08

Sändningar som tål avbrott.

- **Ett avbrott avslutar inte matchen.** Tappar kameran kontakten väntar plattformen på den så länge appen är
  öppen. Först när kameran har varit borta i 15 minuter avslutas sändningen. Förut kunde en minuts avbrott
  avsluta matchen
- **Alla avslutade matcher går att spela.** En match som avslutas av plattformen själv, eller efter att appen
  kraschat, sätts ihop till en repris precis som när man trycker Stopp
- **Inget av inspelningen försvinner efter ett avbrott** mitt i en period
- **Startas appen om under en paus** fortsätter sändningen och inspelningen när kameran är tillbaka
- En match som pågår längre än en timme visas inte längre som avslutad medan den sänds
- Motståndarnas klipp visas som sparade i kameraapp 1.5.0, utan uppdatering av appen
- En andra kamera med dålig uppkoppling kan inte längre starta om sändningsmotorn mitt i en match

## v0.7.0 — 2026-11-07

Gästytor: motståndarlagets höjdpunkter, på en egen yta.

- **Vems höjdpunkt?** Efter stjärnan väljer den som filmar *vårt lag* eller *motståndarna*. Väljer man inget
  inom fyra sekunder sparas klippet för det egna laget. Kräver kameraappen 1.5.0; äldre appar sparar som förut
- **Gästyta per match.** Motståndarnas klipp hamnar aldrig bland föreningens repriser, highlights eller i
  pauskarusellen. De samlas på en egen gästyta som skapas med en slumpad kod när matchens första motståndarklipp
  sparas. Gästen ser bara sina klipp, med matchinfo, resultat och när klippen raderas, och kan ladda ner,
  ladda ner alla och dela
- **Raderas efter 14 dagar.** Gästytan med alla klipp tas bort automatiskt 14 dagar efter matchen, även om
  matchen raderats tidigare
- **I admin** under *Gästytor* syns varje matchs kod och länk, en knapp för att kopiera inbjudan, ny kod,
  och radering av ett klipp eller alla. Raderingar hamnar i raderingsloggen

## v0.6.1 — 2026-11-02

- **Rättning:** en sändning går att starta medan sändningsmotorn står redo och räknar ner till avstängning.
  Sedan v0.5.0 nekades den med "Sändningsmotorn håller på att stängas ner" ända tills motorn stängdes av,
  om motorn hade startats innan någon tryckte på Sänd

## v0.6.0 — 2026-11-02

Matchen i centrum: lag, loggor, bilder, schema och en egen länk per match.

- Under Repriser är highlights hopfällda under avslutade matcher. Tryck på *Höjdpunkter* för att se dem.
  Under en pågående match står de utfällda, så att nya klipp syns direkt. Det du själv fällt ut eller ihop
  står kvar när nya klipp kommer, och en match som tar slut medan du tittar fälls inte ihop framför dig
- **Matchkort.** Matcherna visas med båda lagen och deras loggor, live, kommande och repriser. Under lagen står
  läget: *LIVE · Period 2 · 14 tittare*, tid och plats, eller resultatet. Har föreningen flera lag kan tittarna
  välja att bara se sitt eget lag, och sidan kommer ihåg valet
- **Bilder.** Varje match får en omslagsbild, highlights visar en miniatyr och livekortet en bild ur sändningen
  som byts varje minut. I Hantera kan ni byta omslagsbild. Bilderna syns bara med tittarkoden, som videon
- **Navigera i reprisen.** Markörer visar var perioder, timeouts och höjdpunkter börjar. Tryck på P1–P4 eller ★
  under spelaren för att hoppa direkt dit
- **Lag.** Under *Hantera → Lag* lägger ni in föreningens lag och motståndarnas loggor. Lag som skrivs in i
  kameraappen läggs till av sig själva, och dubbletter kan slås ihop
- **Matchschema.** Lägg in kommande matcher under *Hantera → Matcher*: lag och datum, och om ni vill tid och
  plats. Tittarna ser nästa match på startsidan och kan lägga in den i kalendern. Under en pågående sändning
  syns de kommande matcherna under livekorten. Repriserna samlas per match, också när två kameror filmar samma
  match. Med kameraappen 1.4.0 väljer den som filmar dagens match i appen
- **Dela en match.** Varje match har en egen länk. Delas den i lagets chatt visas en bild med lagens loggor,
  datum, plats och resultatet när matchen är slut. Före matchen står också tiden. Bilden visar inga personer,
  och matchen kräver fortfarande tittarkoden
- **Flera matcher samtidigt.** När en match tar slut eller pausar fortsätter sidan visa de andra som live, och en
  annonserad match syns som ett eget kort

## v0.5.0 — 2026-11-01

Matchresultat på repriserna.

- När matchen är slut frågar kameraappen hur det gick: först det egna lagets poäng, sedan motståndarens.
  Resultatet står sedan på matchkortet under Repriser, i stället för "vs": *Älta 72 – 65 Djurgården*.
  Hoppa över går alltid bra
- Under Hantera → Inspelningar kan ni lägga till, ändra eller ta bort resultatet på varje match, till exempel
  om ingen skrev in det efter matchen eller om det blev fel. Kameran kan bara sätta resultatet det första dygnet
  efter matchen. Sedan är det bara Hantera som kan ändra det
- Kräver kameraappen 1.3.0 för att frågan ska komma efter matchen. Äldre appar fungerar som förut, och
  resultatet sätts då i Hantera

Sändningsmotorn.

- Sändningsmotorn startar bara när någon trycker på *Starta sändningsmotor* i kameraappen, inte när appen öppnas.
  Står den igång utan att någon sänder stängs den av efter 15 minuter i stället för en timme, och appen visar
  hur länge det är kvar
- Motorn går inte att stänga av medan en match sänds eller är pausad, så en kamera kan inte bryta en annans sändning.
  Avstängningen rapporteras nu rätt även när Open Source Cloud tar mer än tio sekunder på sig
- Hantera → Kameror visar vilken version av kameraappen varje kamera har

## v0.4.1 — 2026-10-30

Nytt utseende. Allt fungerar som förut, men det är lättare att hitta.

- På mobilen ligger menyn längst ner: Live, Repriser och Hantera, nåbara med tummen. På datorn sitter den
  i sidhuvudet
- Adminvyn heter nu Hantera. Överst finns adressen att dela, med en knapp som kopierar den. Varje del
  (Utseende, Koder, Om inspelningarna, Kameror, Inspelningar, Version) har en egen sida ett tryck bort.
  Kryssrutan "på begäran" och raderingsloggen ligger under Inspelningar
- Livesändningar visas som stora kort med en tydlig Titta-knapp, och det röda LIVE syns i sidhuvudet bara
  när någon sänder
- Ny typografi, större knappar och kort för repriser och höjdpunkter. Höjdpunktsspelaren lägger sig ovanför
  menyn på mobilen
- Text i klubbfärgen ljusas upp automatiskt om färgen är för mörk för att synas mot bakgrunden

## v0.4.0 — 2026-10-30

Dataskydd. Det är oftast barn på filmen, och föreningen ansvarar för det som spelas in.

- Tar ni bort en match försvinner nu också dess klipp. Tidigare låg klippen kvar och gick att se via delade
  länkar. Klipp från matcher som togs bort före den här versionen syns i adminvyn under "Klipp från
  borttagna matcher" och kan tas bort där
- Enskilda klipp går att ta bort i adminvyn. En delad länk till klippet slutar fungera direkt
- Adminvyn har en raderingslogg. Kryssa i att det ni tar bort görs på begäran, så noteras det. Loggen säger
  vad som togs bort och när, aldrig vem som bad om det
- Ett delat klipp kan fortfarande ses av den som får länken, med förhandsbild i till exempel WhatsApp. Det går
  däremot bara att ladda ner inifrån er Courtside, med tittarkoden
- Fyll i "Om inspelningarna" i adminvyn: ansvarig förening och en e-postadress för frågor. Tittarna ser det
  längst ner på sidan, vid tittarkoden och på delade klipp
- En ny plattform kräver en tittarkod. Att låta alla med adressen titta är ett val man kryssar i
- Kameraappen frågar efter ett kameranamn, som "Läktaren", i stället för den som filmar. Gäller nästa
  version av appen
- Texter till föräldrar och motståndarlag, och en skylt till hallen, finns på courtside.apps.osaas.io/gdpr

## v0.3.5 — 2026-10-30

- Plattformen kan uppdateras direkt från adminvyn: under Version syns vilken version ni kör, och finns en
  nyare kommer en knapp för att uppdatera. Det går inte medan en match sänds. Plattformar på v0.3.4 eller
  äldre behöver uppdateras från courtside.apps.osaas.io en sista gång för att få knappen
- Admin kan se tittarkoden och sätta nya koder under Koder i adminvyn. En ny admin-kod kräver den nuvarande.
  De gamla koderna slutar gälla direkt, och alla tittare behöver ange den nya
- Har man glömt admin-koden och inte kommer in alls gäller fortfarande "Glömt admin-koden?" på
  courtside.apps.osaas.io

## v0.3.4 — 2026-10-30

- Delade höjdpunkter går att öppna. Länken från Dela-knappen (till exempel i WhatsApp) gav tidigare
  "Route GET:/c/… not found"; nu visar den förhandsvisning i chatten och spelar klippet när man klickar

## v0.3.3 — 2026-10-30

- Parningskoden kan skannas med telefonens vanliga kamera: den öppnar Courtside-appen och kopplar kameran
  direkt. Tidigare öppnade den plattformens webbsida i Safari
- En kamera som redan är kopplad till en klubb byter inte klubb av en skanning, utan säger att den först
  ska kopplas bort under inställningar
- Kameraappen behöver vara byggd från den här versionen för att läsa den nya koden, även i appens egen skanner

## v0.3.2 — 2026-10-30

- Admin kan logga in även när matcherna är öppna för alla utan tittarkod. Tidigare ledde admin-koden
  till tittarsidan och Admin-fliken kom aldrig fram
- En felskriven kod ger "Fel kod" i stället för att släppa in en som tittare
- Utan tittarkod säger kodrutan att den är för admin, med en knapp för att titta utan kod

## v0.3.1 — 2026-10-30

- Inloggningen överlever en omstart eller uppdatering. Tidigare loggades admin och tittare ut i det tysta,
  och i adminvyn misslyckades sedan allt som sparades, till exempel byte av logotyp
- Byte av logotyp visar resultatet, eller felet, direkt bredvid knappen
- Har admin-inloggningen gått ut säger sidan det och ber om koden igen
- Adminvyn visar vilken Courtside-version plattformen kör

## v0.3.0 — 2026-10-29

- En parad kamera får starta och stänga sändningsmotorn och meddela tittare. Tidigare krävde de anropen
  API-nyckeln, så kameraappen kunde aldrig starta en sändning
- Kameran ser antalet tittare utan tittar-PIN
- Kameraappen kräver den här versionen: den säger till om plattformen är äldre och behöver uppdateras

## v0.2.0 — 2026-10-29

- New platforms get their own address, `shortname.apps.osaas.io`
- The admin can remove the whole platform: recordings, instances, settings, app and tokens
- Logo, name and colour in the admin view; the owner can always get back in with the OSC account
- The camera can be disconnected from its club in settings
- Installer: faster, retries passing OSC errors, explains the wait and what to do when it fails
- `/health` reports which version is running

## v0.1.0 — 2026-10-25

First public release: the kit, the pause flow and the landing-page installer.
