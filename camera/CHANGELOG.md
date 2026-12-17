# Kameraappen — versioner

Appens version säger vilka funktioner en kamera har. Den syns i appen under
kugghjulet, och klubbens admin ser varje kameras version under Hantera → Kameror.
Därför får varje version som når en telefon, oavsett om det sker via TestFlight,
App Store eller Xcode, ett nytt nummer och ett avsnitt här.

Kameraappen har egna versionsnummer, skilda från plattformens (`CHANGELOG.md` i
roten). En funktion som kräver både en ny app och en ny plattform står i båda.

## Så släpps en ny version

1. Lägg till ett avsnitt nedan, `## X.Y.Z — datum`, med vad som är nytt i några
   rader som en lagledare förstår.
2. Kör `camera/release.sh X.Y.Z`. Skriptet sätter versionen och räknar upp
   byggnumret i `project.yml` och i Xcode-projektet. Allt annat i projektet,
   som signeringen, lämnas orört.
3. Bygg och installera, eller ladda upp till TestFlight.
4. Checka in och tagga: `git tag camera-vX.Y.Z`.

Rättas något i en version som inte nått någon telefon än, räcker det att köra
`release.sh` med samma version igen. Då räknas bara byggnumret upp.

Ändra versionen så här: 1.1.0 → 1.1.1 för rättningar, 1.1.0 → 1.2.0 för nya
funktioner.

## 1.8.0 — 2026-12-14

Inspelningen kräver också att klubbens plattform är uppdaterad. Mot en äldre plattform sänder appen som förut.

- **Matchen spelas in på telefonen** medan du sänder, så att reprisen blir hel även när nätet är dåligt. Välj
  under kugghjulet om den ska spelas in i högre kvalitet än sändningen, i samma, eller inte alls.
  Inspelningen blir aldrig sämre än sändningen
- **Spela bara in** filmar en match utan att sända den, till exempel när det inte finns något nät. Svarar
  klubben inte när du ska börja kan du välja Spela in utan att sända direkt. Du kan också sluta sända mitt
  i matchen och fortsätta spela in
- Inspelningen laddas upp av sig själv efter matchen, höjdpunkterna först, och tas bort från telefonen när
  klubben har fått allt. Listan Inspelningar visar hur långt det har kommit. Appen påminner om en match
  blir liggande
- **Fortsätt matchen** med ett tryck om appen stängdes mitt i. Det som redan filmats finns kvar
- Stjärnor, period och resultat sparas på telefonen och skickas när nätet är tillbaka
- Appen varnar när batteriet, värmen eller utrymmet hotar inspelningen, och säger tydligt till när
  matchen inte spelas in. När det finns plats igen fortsätter den av sig själv

## 1.7.0 — 2026-12-14

- **Bildstabilisering** som dämpar skakningar när du filmar för hand. Den är på från början. Stäng av den om
  du använder gimbal eller stativ: på startsidan under Sändningskvalitet, eller mitt i sändningen med den nya
  knappen Bildinställningar i övre raden. Valet sparas i telefonen
- Kvaliteterna 1080p och 1080p HQ filmas nu i 1080p. Förut filmade kameran i 720p och bilden förstorades
- Ljud och bild börjar på samma ögonblick i varje sändning, även när stabiliseringen fördröjer bilden
- Bara i byggen från Xcode: Bildinställningar visar också ett testval mellan Apples lägen, och vad kameran
  faktiskt levererar. Det är till för matchtestet (#241) och finns inte i TestFlight eller App Store

## 1.6.0 — 2026-11-11

- Öppnar du en kamerainbjudan fylls klubbens adress i av sig själv, och du skriver bara in koden från
  inbjudan. Det fungerar också att skanna inbjudans QR-kod i appen eller klistra in hela länken i adressfältet.
- Skriver man in en adress som inte är en klubbs Courtside, till exempel courtside.apps.osaas.io, säger appen
  det i stället för att visa ett tekniskt fel.

## 1.5.1 — 2026-11-08

- Tappar sändningen kontakten utan att telefonen tappar nätet, till exempel vid byte mellan wifi och
  mobilnät, märker appen det nu och återansluter av sig själv. Förut stod den kvar på LIVE och skickade
  ingenting
- Appen ger aldrig upp att återansluta under en match, och öppnar aldrig två anslutningar samtidigt
- Motståndarnas klipp visas som sparade. Förut stod det "Klipp misslyckades" fast klippet hade sparats
- Har servern avslutat sändningen säger appen det, i stället för att visa LIVE

## 1.5.0 — 2026-11-08

- Efter tryck på stjärnan väljer du vems höjdpunkt det är: två stora knappar med **ditt lag** och
  **motståndarna**. Motståndarnas klipp hamnar i matchens gästyta, inte bland era höjdpunkter
- Klippet gäller ögonblicket du tryckte på stjärnan, inte när du valde lag. Väljer du inget inom
  4 sekunder sparas det för ditt lag. Bekräftelsen säger vart klippet gick, t.ex. "Sparat för Nacka"
- Kräver plattformen v0.7.0 eller senare; med en äldre plattform syns inget val och stjärnan fungerar som förut

## 1.4.0 — 2026-11-02

- Startskärmen visar **Dagens matcher** ur klubbens schema. Tryck på en match så fylls lagen i, och
  sändningen hamnar på rätt match bland repriserna. Finns bara en match i dag är den redan vald
- **Annan match** fungerar som förut: du skriver lagen själv. Kräver plattformen v0.6.0; med en
  äldre plattform syns inga matcher och allt fungerar som i dag

## 1.3.0 — 2026-11-01

- När du stoppar en sändning frågar appen hur matchen slutade: först ditt lags poäng, sedan motståndarens.
  Resultatet syns på matchkortet bland repriserna. Tryck **Hoppa över** om ni inte räknar resultat
- Frågan kommer bara när plattformen kör v0.5.0 eller senare, och inte efter inspelningar kortare än 10 sekunder

## 1.2.0 — 2026-11-01

- Sändningsmotorn startar inte längre av sig själv när appen öppnas. Starta den
  med **Starta sändningsmotor** när det är dags. Det tar 1–3 minuter
- Systemstatus uppdateras av sig själv. Motorn visas som Avstängd, Startar…
  eller Redo, och när ingen sänder står det hur länge det är kvar innan den
  stängs av automatiskt (efter 15 minuter, kräver plattform v0.4.2)
- **Stäng av sändningsmotor** frågar först. Med plattform v0.4.2 vägrar den om
  någon sänder eller en match är pausad. Appen väntar upp till en minut på att motorn stängs av
  och visar sedan dess verkliga läge
- **Meddela tittare** om en kommande match fungerar utan att sändningsmotorn är
  igång. Det räcker att servern svarar
- Appens version syns under kugghjulet och skickas till klubben. Admin ser den
  under Hantera → Kameror (kräver plattform v0.4.2)

## 1.1.0 och 1.1.1 — 2026-10-31

Testbyggen som bara installerades på utvecklarens telefon. Ersatta av 1.2.0.

## 1.0 — till och med 2026-10-30

Versionen innan versionerna började räknas. Alla kameror som inte rapporterar
någon version kör den. Den har parning med QR-kod eller kod, sändning med paus
för periodvila och timeout, höjdpunkter, klubbens färg och logga, kameranamn och
integritetsmanifest. Sändningsmotorn startar automatiskt när appen öppnas.
