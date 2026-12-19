# Era videor och klipp — så tappar ni dem aldrig

Courtside körs på ert eget konto hos Open Source Cloud (OSC). Matcherna och klippen ligger i er egen lagring,
i ert konto. Det betyder att ni äger dem och att bara den ni ger en kod kan se dem. Det betyder också att ingen
annan kan ta fram dem om de försvinner. Den här sidan säger vad som krävs för att det inte ska hända.

## Var ligger videon?

I en lagringstjänst i ert OSC-konto, som heter `<klubbnamn>storage`. Den skapades när ni startade Courtside.
Där finns hela matcher, klipp, miniatyrbilder och er logotyp, och varje matchs lag, datum och resultat.
Varje match får en omslagsbild: miniatyren från matchens första klipp, eller annars en bild ur inspelningen som
tas när den stoppas. Medan en match sänds sparas en bild ur sändningen ungefär varje minut, så att livekortet
visar vad som händer. Den bilden tas bort när sändningen slutar. Bilderna ur inspelningen syns bara med
tittarkoden, precis som videon.
Till varje match sparas också om varje paus var en periodvila eller en timeout och när den började och slutade,
och till varje klipp var i matchen det börjar, så att reprisen kan hoppa dit.

Följer hallens resultattavla med i sändningen sparas ställning, period och matchklocka bredvid inspelningen, så att
spelaren kan visa dem på bilden. Det är bara siffror, ingen bild av tavlan. De raderas med matchen.

Har appen stängts eller nätet försvunnit kan en match bestå av flera inspelningar. Varje inspelning sparar vilken
kamera som filmade (kamerans id hos er, eller ett id för telefonen om den inte är parad) och vilken inspelning
den fortsätter. På webben är de en film. Tar ni bort matchen raderas alla inspelningar i den, med klippen. Till
inspelningen sparas också var det saknas bild, när det hände och hur länge. Vilken kamera det var visas inte för
tittarna.

Ett tryck på stjärnan som kommer fram sent, för att nätet var borta, klipps där det trycktes. Klippet sparar när
det trycktes och ett slumpat id, så att samma tryck aldrig ger två klipp. Finns det ingen bild från den stunden
väntar trycket i `config/pending-clips.json`: tid, lag, eventuell text och vilken inspelning det gäller. Det syns
aldrig för tittarna, och raderas när det blir ett klipp eller när matchen tas bort.

När ni tar bort en match, ett klipp eller en match ur spelschemat sparas dess id i `config/deleted-marks.json`, så att en telefon som
skickar något senare inte kan ta tillbaka det. Där finns bara slumpade id:n och när de togs bort. Poster som är
äldre än ett år rensas nästa gång något tas bort.

Kameran kan spela in matchen på telefonen också. Den inspelningen är en reserv och ligger bara i appen, inte bland
telefonens bilder. Behövs den, för att nätet försvann eller för att bilden är bättre än i sändningen, laddar appen
upp den efter matchen. Den läggs i `uploads/<id>/` i er lagring och reprisen och klippen görs om med den.
Telefonen raderar sin kopia när reprisen är klar, eller när plattformen säger att den inte behövs. I samma mapp
ligger en lista över inspelningen: lag, datum, kamerans namn, och när någon tryckte på stjärnan, paus eller satte
resultatet.

Fotografen kan svara på vilken match det var, eller sätta resultatet, när reprisen redan finns. Då flyttas
reprisen, klippen och motståndarens klipp till rätt match. Är det ett annat motståndarlag får de en ny kod, och
den gamla slutar visa klippen.

- Går delar av inspelningen inte att läsa, och sändningen saknar bild där, behåller telefonen sin kopia även om
  reprisen byts.
- Den gamla reprisen och det uppladdade raderas sju dagar efter att reprisen byttes. Saknas reprisen då utan att
  ni har tagit bort den, ligger allt kvar.
- En uppladdning som inte rörts på 30 dagar raderas.
- Motståndarens klipp försvinner 14 dagar efter matchen som vanligt, även om de gjordes först efter uppladdningen.
- Tar ni bort matchen raderas det uppladdade direkt, och telefonen får veta det om den försöker skicka mer. En
  uppladdning som pågick just då rensas inom en timme. Detsamma gäller en match som inte sändes och som ni tar
  bort ur spelschemat innan inspelningen har kommit.

Vilka inspelningar som är på väg står i `config/recordings.json`: kameran, lagen, datumet och hur långt den har
kommit, och vad telefonen senast sa om match och resultat. Det kan bara admin se. När matchen tas bort finns bara slumpade id:n kvar där. Posten försvinner efter ett år.

Tas en match bort försvinner resultatet och bilderna med den. Inställningar och koder ligger i `<klubbnamn>config`.

Lagen under *Hantera → Lag* ligger i samma lagring: listan i `config/teams.json` och varje lags logga i
`config/teams/<id>`. Ett lag har namn, kortnamn, färg och eventuellt en logga. Matcherna sparar lagens namn
som text och hittar sitt lag via namnet. Tar ni bort ett lag finns matcherna kvar. Loggorna visar
inga personer och kan ses utan kod, som klubbens logotyp. Tas Courtside bort följer lagen och loggorna med.
Lagen från matcher som spelades in innan registret fanns läggs in i registret en gång, när plattformen
uppdateras. Att det är gjort noteras i `config/backfill.json`, så att ett lag ni tar bort inte kommer tillbaka.

Matcherna under *Hantera → Matcher* ligger i `config/matches.json`: datum, tid, plats och de två lagen (lagets
id i registret och dess namn), och om matchen inte sänds utan läggs upp efteråt. Slutar en kamera sända men
fortsätter spela in sparas när den sa det och vilken kamera det var. Tittarna ser bara att hela matchen läggs
upp efteråt, i högst 14 dagar.
Varje inspelning vet vilken match den hör till. En match som filmats utan att väljas i schemat läggs in där av
sig själv. Resultatet ligger kvar på inspelningen, och matchen visar det från
sin senaste inspelning som har ett. En match utan inspelningar kan tas bort under Matcher. Har den inspelningar
tar ni bort dem under *Inspelningar*, så att raderingsloggen gäller. Schemat syns bara med tittarkoden. Tas
Courtside bort följer schemat med.
Undantaget är en delad matchlänk: förhandsbilden i chatten visar utan kod lagen, datumet och resultatet.
Bilden ritas av Courtside och visar inga personer, och den sparas inte i lagringen. Själva matchen kräver
fortfarande tittarkoden.

Till varje parad kamera sparas, förutom namnet, om den får spara kopior av inspelningar utanför appen. Det är
avstängt tills ni slår på det.

Sponsorerna under *Hantera → Sponsring* ligger i samma lagring, i `config/sponsors.json` (version 2). Där
finns varje sponsor med namn, länk, paket, vilka lag den gäller (inga lag betyder hela klubben), ytor som
är avstängda för just den sponsorn och om den är aktiv. Där finns också paketen (Platinum, Guld och Silver
som förval) med vilka ytor de ger, vilka ytor som är påslagna, sponsorklippen i den ordning de spelas,
pauslängderna och när säsongen börjar. Filen innehåller inga personuppgifter om tittarna. En fil från
v0.8 läses som version 2 utan att skrivas om, tills ni ändrar något, så att en återgång till v0.8.1 hittar
sina klipp.

Varje sponsors logga ligger i `config/sponsor-logos/<id>`, som PNG på högst 512 px. Loggorna kan ses utan
kod, som lagens loggor. Tar ni bort en sponsor eller dess logga raderas filen.

Varje sponsorklipp ligger under `sponsors/<id>/`, omkodat till 1080p med en miniatyrbild. Filen ni laddade
upp raderas när omkodningen är klar. Klippen visas bara med tittarkoden. Tar ni bort ett klipp följer dess
filer med.

Hur många som såg sponsorerna sparas i `stats/sponsors/<säsong>/<match>.json`, en fil per match. Säsongen
är året den börjar: `2026` är säsongen 2026/27. Filen innehåller matchens datum och lag och, per sponsor,
plats i matchen och live eller repris, bara antal: olika tittare, starter, sedda klart, med ljud. Den
innehåller aldrig vem som tittade. Antalen sparas var femte minut, när sändningen slutar och, om det
hinns med, när plattformen stängs för en omstart eller uppdatering. Startas plattformen om under en match kan en tittare räknas två gånger i den
matchen. Filerna ligger kvar när en sponsor tas bort, så att rapporten för säsongen går att ta fram.
Rapporten finns under *Sponsring → Rapport*.

**Erbjudanden och kuponger.** En sponsors erbjudande (text, rabattkod, länk, när det kan hämtas, sluttid och
om personalen löser in det) och ett eventuellt tillägg (en gång eller en månad) ligger på sponsorn i
`config/sponsors.json`. När en tittare hämtar ett erbjudande skapas en kupong i `coupons/<id>.json`. Den
innehåller en kopia av erbjudandet, sponsorn, matchen och platsen den hämtades på, när den hämtades och när
den löstes in. Den innehåller inget om tittaren: inget namn, ingen mejladress, inget telefonnummer och inget
tittar-id. Id:t är ett långt slumptal som bara finns i kupongens länk. Kupongen sparas i 24 timmar efter sin
sluttid. Sedan raderas den och blir en rad i kupongloggen, `stats/coupons/<säsong>/<sponsor>.json`, utan id:
erbjudandets text, match, plats, live eller repris, när den hämtades och när den löstes in. Loggen är en del
av sponsorstatistiken och sparas som den. Antalet som öppnade, hämtade och löste in erbjudandet räknas per
plats i samma filer som de andra antalen.

I tittarens webbläsare sparas länkarna till de kuponger den har hämtat (`courtside-coupons` i webbläsarens
lokala lagring): kupongens id, sponsorns namn, erbjudandet och sluttiden. En kupong som har gått ut tas bort
därifrån nästa gång listan läses.

**Sponsorsidan.** Det admin skriver om sponsorn (om företaget, adress, öppettider, telefon, mejl,
webbplats och vilka klipp som visas) ligger på sponsorn i `config/sponsors.json`. Bilderna ligger i
`config/sponsor-pages/<sponsor>/` som JPEG på högst 1 600 px. Sponsorsidan, kupongerna och sidans klipp kan
ses utan tittarkod, så att den som skannar QR-koden på tv:n kan öppna dem. Tar ni bort sponsorn följer
bilderna med.

Tas Courtside bort försvinner sponsorerna, loggorna, klippen, kupongerna och antalen.

## Vad får videon att försvinna?

| Det här | Händer med videon |
|---|---|
| Ni raderar en match i adminvyn | Matchen är borta för gott |
| Ni tar bort Courtside på courtside.apps.osaas.io | **Allt** är borta: matcher, klipp, inställningar |
| Någon tar bort lagringstjänsten i OSC | **Allt** är borta |
| OSC-kontot sägs upp eller slutar betalas | Tjänsterna stängs av, och videon riskerar att försvinna med dem |
| Ni glömmer admin-koden | Ingenting. Videon finns kvar, och ni kommer in igen (se nedan) |
| Courtside startas om eller uppdateras | Ingenting |

## Så skyddar ni er

1. **Håll OSC-kontot betalt och i en förenings händer.** Lägg kontot på en adress som föreningen äger,
   inte på en enskild förälder som kan sluta. Se till att minst två personer kan logga in.
2. **Spara det ni vill behålla.** OSC:s inbyggda backup gäller databaser, inte videolagringen. Det finns
   alltså ingen automatisk kopia av matcherna. Klipp kan laddas ner direkt från sidan. Ladda ner de klipp
   ni vill spara för alltid.
3. **Ta bara bort med flit.** Borttagning av Courtside kräver att ni skriver in klubbnamnet. Det går inte
   att ångra, inte heller för Eyevinn.

## Glömt admin-koden?

Ni blir aldrig utelåsta. Logga in på courtside.apps.osaas.io med det OSC-konto som startade Courtside och
välj **Glömt admin-koden?**. Ni får en ny uppsättningskod och väljer en ny admin-kod. Tittarkoden och alla
inspelningar finns kvar. Har ni glömt lösenordet till OSC-kontot återställer ni det hos OSC.

## Vad Eyevinn kan och inte kan göra

Eyevinn tittar inte på, använder eller delar era filmer. Open Source Cloud, som Eyevinn driver, lagrar dem åt er.
Eyevinn är då personuppgiftsbiträde åt föreningen enligt [OSC:s biträdesavtal](https://www.osaas.io/dpa), se
[gdpr/osc.md](gdpr/osc.md). Courtside agerar bara på ert konto när ni själva är inloggade på
courtside.apps.osaas.io och ber om det: vid installation, uppdatering, reparation eller *Glömt admin-koden?*.

Vi kan inte återställa något som raderats. Det finns ingen kopia hos oss.

## Ert ansvar för det som spelas in

Det är oftast barn och ungdomar på filmen. Föreningen bestämmer och ansvarar för

- att föräldrar vet att matcherna sänds och spelas in, och var de kan se dem
- att det finns en tittarkod, så att bara de som fått den kan titta
- hur länge inspelningar sparas, och att ni tar bort dem efter det
- att ni kan ta bort en match om någon ber om det. Det gör ni i adminvyn
