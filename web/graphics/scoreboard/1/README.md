# Courtside resultattavla 1.0.0

Öppna paketmappen i OGraf Devtool som en lokal mapp. Manifestet beskriver den fristående realtidsgrafiken med ett steg. `scoreboard.js` exporterar en egen webbkomponent som renderaren registrerar och placerar över videon. [EBU OGraf v1](https://ograf.ebu.io/v1/specification/docs/Specification.html)

Anropa `load({ data, renderType: "realtime" })` före `playAction({ goto: 0 })`. Visa igen med steg 0 efter `stopAction()`. Vid borttagning anropas `dispose()`. `updateAction({ data, skipAnimation: true })` uppdaterar synliga värden direkt. Vanliga poängökningar på högst tre poäng får en kort markering när `animate` är på och tittaren har valt vanlig rörelse.

En uppdatering behåller utelämnade fält, även inne i lagobjekten. Skicka `null` för att nollställa poäng, period, klocka, logotyper eller sponsor. Noll poäng visas som `0`. Skicka hela sponsorprofilen när den ändras. Saknat eller okänt tema använder Standard vid inläsning. Vid en uppdatering behålls tidigare tema om fältet utelämnas. `spoken` är tavlans samlade tillgängliga namn och bör innehålla de matchvärden som för tillfället visas, inklusive klockan när den är tillgänglig.

Sätt `large: true` i `load()` eller `updateAction()` för att visa en större resultatskylt nere till vänster med hela lagnamnen. Hörnläget är standard vid inläsning.

Sätt `rail: true` för att visa en stående resultatpanel. Värden monterar grafiken i en positionerad behållare som fyller spelarens höjd och är 14 % av spelarens bredd. Grafiken fyller behållaren och visar kortnamnen när panelen är smal. `large: true` har företräde om båda fälten är aktiva. Värden kan då använda en behållare som fyller hela spelaren.

Den stora skyltens dekor rör sig när tittaren tillåter rörelse. Använd `skipAnimation: true` vid uppspelning eller byte av format eller tema för att visa en stillbild. Värden kan pausa och återuppta dekoren med CSS-variabeln `--graphic-play-state` (`paused` eller `running`). Poäng och matchklocka uppdateras oberoende av dekoren.

Hörnläget och den stora resultatskylten förankras nere till vänster. I de lägena kan värden ange `--score-clearance` i pixlar för att lämna utrymme för synliga spelarreglage. Matchtiden behåller sin bredd och laglogotyperna döljs när utrymmet blir mindre.

Värden levererar färdig visningsdata, inklusive klocktexten och synkad matchställning. Adresser som börjar med `./` läses relativt grafikpaketet. Spelaren kan lämna absoluta adresser till logotyper. `sponsorRow` returnerar den synliga raden när layouten rymmer den och en angiven logotyp har laddats.

## Exempel

I `examples/` finns samma fiktiva match för alla åtta teman. `examples/large.json` visar den stora resultatskylten med laglogotyper och en sponsorprofil. Prova med och utan resultatrad genom att sätta `sponsor` till en hel exempelprofil eller `null`. `examples/unknown.json` visar både noll poäng och okänd poäng samt saknad matchtid. Alla grafikresurser i exemplen är lokala och fiktiva. Skicka JSON-exemplen som `data` till `load()`. OGraf Devtools genererade formulär täcker GDD-fälten med enkel typ. Fälten som får vara `null` valideras med JSON Schema och kan lämnas som initialdata.
