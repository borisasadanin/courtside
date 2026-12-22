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

Den verifierade huvudfotografen skickar händelsen som JSON till `POST /api/streams/:id/ograf/events` med sitt verifierade `timebaseId` utöver händelsen. Det fältet kontrolleras mot kamerans aktuella bevis och finns bara i det inkommande kommandot. Efter serveromstart krävs en ny signerad utmaning. Kvittot innehåller `id` och `endsAtMs` för en bekräftad visning. Appen räknar ned från den bekräftade sluttiden. En utebliven stängning förlänger inte visningen. Vid visning kräver servern ett synkat bildankare med läsbara poäng. Gränsen 10 s mellan bildankare och kommando ska mätas i verkliga sändningar.

## Matchövergångar (#415)

`pause` anger periodpaus, `timeout` timeout, `resume` återstart och `first-frame` första återupptagna matchbild. Dessa använder `matchTimeMs` utan varaktighet eller mål. `final` kräver `reason: "confirmed"`; 0:00, förlängning, nätbortfall, kamerabyte eller sändningsstopp är inte bevis för matchslut.

Appen använder senaste verifierade bild före paus och första verifierade bild efter återupptagning. För övergångar vars HLS-segment är fördröjt gör appen korta omförsök med samma id och matchtid. Servern stämmer av övergången mot sändningens del och bevarade bildankare.

Vid uttrycklig bekräftelse skickar appen `final` i det valfria fältet `graphic` med `DELETE /api/streams/:id`. Grafikverifieringen får högst två sekunder innan videostoppet fortsätter. Äldre inspelningar utan bekräftelse får inget automatiskt matchslut. Vid ersättningsfilm används metadata som följer med bilden eller synkroniserade Pi-prov och händelsepositioner i telefonens inspelningsdel. Telefonloggen ger bildpositioner och poäng för den ersatta videon. Matchens publika händelsehistorik kommer fortfarande från de verifierade serveranropen.
