# Grafikhändelser för kamerastyrda matcher (#395)

Samordningskontrakt, version 1, valideras och lagras av servern.

Varje händelse har `version: 1`, ett unikt `id`, `matchId`, `cameraId`, `type` och `matchTimeMs`: en ändlig, icke-negativ tid i millisekunder på matchens gemensamma tidslinje. Kameraidentiteten beskriver källan; olika kameror för samma match använder samma matchtidsreferens. Serverns mottagningstid är endast diagnostik och får aldrig ersätta `matchTimeMs`. Utan säker mappning från kameratid till matchtid ska en händelse inte publiceras som synkroniserad.

`type` är `show-panel`, `show-scoreboard` eller `close`. En visning har `durationMs`, en ändlig positiv varaktighet i millisekunder; utelämnad varaktighet betyder 5000 ms. `close` har `targetId`, identiteten på den visning som avslutas. Stopp av en äldre visning får inte påverka en senare aktivering. Paus, timeout och bekräftat matchslut avslutar aktiv manuell visning permanent; återstart återaktiverar den inte. Avslutsorsak kan härledas från matchövergången respektive `close` eller tidsgränsen.

```json
{"version":1,"id":"a","matchId":"m1","cameraId":"cam1","type":"show-panel","matchTimeMs":12000}
{"version":1,"id":"b","matchId":"m1","cameraId":"cam1","type":"close","matchTimeMs":14000,"targetId":"a"}
{"version":1,"id":"c","matchId":"m1","cameraId":"cam2","type":"show-scoreboard","matchTimeMs":18000,"durationMs":5000}
{"version":1,"id":"d","matchId":"m1","cameraId":"cam1","type":"close","matchTimeMs":20000,"targetId":"a"}
{"version":1,"id":"e","matchId":"m1","cameraId":"cam2","type":"show-panel","matchTimeMs":24000,"durationMs":8000}
```

Validering måste avvisa okända versioner och typer, fel match, saknade identiteter, icke-ändliga eller negativa tider och icke-positiva varaktigheter. Äldre tiosekundersmarkeringar behåller sitt befintliga format och sin läsning; de ska inte tolkas om som version 1.

## Matchövergångar (#415)

`pause` anger periodpaus, `timeout` timeout, `resume` återstart och `first-frame` första återupptagna matchbild. Dessa använder `matchTimeMs` utan varaktighet eller mål. `final` kräver `reason: "confirmed"`; 0:00, förlängning, nätbortfall, kamerabyte eller sändningsstopp är inte bevis för matchslut.

Historiken bevarar matchtider utan att hitta på ursprunglig videotid. Koppling till verkliga produktionshändelser och tidsmappning för ersättningsfilm återstår; äldre inspelningar utan bekräftelse får inget automatiskt matchslut.
