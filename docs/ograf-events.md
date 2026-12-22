# Grafikhändelser för kamerastyrda matcher (#395)

Samordningskontrakt, version 1, valideras och lagras av servern.

Varje händelse har `version: 1`, ett unikt `id`, `matchId`, `cameraId`, `type` och `matchTimeMs`: en ändlig, icke-negativ tid i millisekunder på matchens gemensamma tidslinje. Kameraidentiteten beskriver källan; olika kameror för samma match använder samma matchtidsreferens. Serverns mottagningstid är endast diagnostik och får aldrig ersätta `matchTimeMs`. Utan säker mappning från kameratid till matchtid ska en händelse inte publiceras som synkroniserad.

## Gemensamt tidsankare

Matchens ankare är `piId`, `timebaseId` och `originSampleTimeMs` från det första verifierade, signerade Pi-svaret. Matchtid är Pi:ns monotona tid minus `originSampleTimeMs`; alla kameror måste använda samma ankare. Serverns mottagningstid används aldrig som ersättning. En annan Pi eller tidsbas saknar säker mappning och får inte publicera synkroniserad matchtid.

`type` är `show-panel`, `show-scoreboard` eller `close`. En visning har `durationMs`, en ändlig positiv varaktighet i millisekunder; utelämnad varaktighet betyder 5000 ms. `close` har `targetId`, identiteten på den visning som avslutas. Stopp av en äldre visning får inte påverka en senare aktivering. Paus, timeout och bekräftat matchslut avslutar aktiv manuell visning permanent; återstart återaktiverar den inte. Avslutsorsak kan härledas från matchövergången respektive `close` eller tidsgränsen.

```json
{"version":1,"id":"a","matchId":"m1","cameraId":"cam1","type":"show-panel","matchTimeMs":12000}
{"version":1,"id":"b","matchId":"m1","cameraId":"cam1","type":"close","matchTimeMs":14000,"targetId":"a"}
{"version":1,"id":"c","matchId":"m1","cameraId":"cam2","type":"show-scoreboard","matchTimeMs":18000,"durationMs":5000}
{"version":1,"id":"d","matchId":"m1","cameraId":"cam1","type":"close","matchTimeMs":20000,"targetId":"a"}
{"version":1,"id":"e","matchId":"m1","cameraId":"cam2","type":"show-panel","matchTimeMs":24000,"durationMs":8000}
```

Valideringen avvisar okända versioner och typer, fel match, saknade identiteter, tider som saknar giltig heltalsrepresentation och varaktigheter utanför intervallet 1–300 000 ms. Äldre tiosekundersmarkeringar behåller sitt befintliga format och sin läsning.

Den verifierade huvudfotografen skickar händelsen som JSON till `POST /api/streams/:id/ograf/events`. Kvittot innehåller `id` samt `endsAtMs` för en bekräftad visning. Kommandot skickas en gång under pågående filmning, och en utebliven stängning ändrar inte sluttiden. Vid visning kräver servern ett synkat bildankare med läsbara poäng. Gränsen 10 s mellan bildankare och kommando ska mätas i verkliga sändningar.

## Matchövergångar (#415)

`pause` anger periodpaus, `timeout` timeout, `resume` återstart och `first-frame` första återupptagna matchbild. Dessa använder `matchTimeMs` utan varaktighet eller mål. `final` kräver `reason: "confirmed"`; 0:00, förlängning, nätbortfall, kamerabyte eller sändningsstopp är inte bevis för matchslut.

Servern stämmer av övergångar mot sändningens del och bevarade bildankare. Kopplingen från kamerans verkliga övergångar behöver provas. Äldre inspelningar utan bekräftelse får inget automatiskt matchslut. Vid ersättningsfilm används metadata som följer med bilden eller en explicit loggad position i telefonens inspelningsdel.
