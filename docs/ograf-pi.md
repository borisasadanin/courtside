# Pi-data och huvudfotograf (#400)

Pi:n är en gemensam källa till matchklocka, poäng och monotona tider. En parkoppling ger telefonen rätt att läsa från en viss Pi. Courtside tilldelar separat styrbehörighet för en viss match till en verifierad kamerainstallation. Matchen håller kvar den första behöriga huvudfotografen vid omstart av appen och korta avbrott. En annan telefon som läser samma Pi får samma tider och siffror. Kamerans egen kontaktindikator är aldrig ett behörighetsbesked från servern.

## Enhet, transport och tid

- Ett lokalt parkopplingsunderlag sparar Pi-identitet, tillgängliga anslutningsvägar och Pi:ns publika enhetsnyckel. Lösenord och liknande anslutningsuppgifter sparas i iOS-nyckelringen. En sparad enhet kan glömmas. Automatisk återanslutning försöker endast med den valda Pi:n.
- Föreslaget Wi-Fi-gränssnitt är `POST /api/camera/v1/sample` över HTTPS på den valda enheten. Hallens nät och internetstatus mäts separat från Pi-flödet. BLE använder samma meddelanden via en läs- och skrivbar GATT-tjänst. Annonser eller nätverksnamn används bara för att hitta en kandidat.
- Begäran innehåller `nonce`, en ny slumpmässig Base64-kodad utmaning per tidmätning. Svaret består av `payload` och `signature`, båda Base64. `payload` är UTF-8-JSON med versionsfält, samma `nonce` och fälten nedan. Använd Ed25519 genom plattformens bibliotek för att verifiera de exakta payload-byte med den nyckel som sparades vid parkopplingen. Ett svar från en annan enhet, utmaning eller tidsbas kan aldrig överta en pågående anslutning. Använd iOS ordinarie TLS-verifiering för HTTPS.
- Pi:n mäter både lästid och svarstid med samma monotona tid sedan start. Telefonen registrerar egen monoton tid vid skickat anrop och mottaget verifierbart svar. Punktestimatet utgår från mitten av intervallet, med minst halva tur-och-retur-tiden som osäkerhet. Uppdatera regelbundet och provta gärna flera gånger med kort mellanrum. Synk är bekräftad när senaste användbara svar är under en sekund gammalt och felgränsen högst 50 ms. Vid omstart eller byte av väg krävs ny mätning. Matchklockan används endast som visningsvärde.

```json
{
  "version": 1,
  "nonce": "AAECAwQFBgcICQoLDA0ODw==",
  "deviceId": "test-board",
  "timebaseId": "test-boot-1",
  "sampleId": 351,
  "sampleTimeMs": 71200,
  "replyTimeMs": 71240,
  "home": { "value": 0, "sinceMs": 70500 },
  "away": { "value": 8, "sinceMs": 70500 },
  "period": { "value": 2, "sinceMs": 65000 },
  "clock": { "hundredths": 5950, "direction": 0, "step": 1, "sinceMs": 71000 }
}
```

Identiteten för en avläsning är kombinationen `deviceId`, `timebaseId` och `sampleId` oavsett transport. Varje läst värde kan vara `null`. En fungerande transport kan alltså bära en okänd klocka eller ett okänt lagresultat. Poängtalen är tavlans hemma/borta. Telefonen markerar bortamatch separat. `direction` och `step` följer samma format som serverns H.264-metadata.

Varje inspelning mappar sin egen bildtid till matchtiden. Pi:ns epoch och avläsningstiden i den epochen används som ankare. En ny Pi-epoch tilldelas mappning först när det finns en säker koppling till den pågående inspelningen. Tidigare händelser och deras sluttider behåller tidigare mappning. Telefonen skickar ingen manuell visning när matchtid saknas och förlänger ingen redan bekräftad visning.

## Provdata och verifiering

| Prov | Indata | Förväntat |
| --- | --- | --- |
| Huvudfotograf och extrakamera | Två olika kamerainstallationer delar `test-board` och `test-boot-1` | Båda får provets siffror och tidsbas. Bara den första serververifierade, behöriga kameran får styra. En ny anslutning ändrar inte rollen. |
| Stoppad matchklocka | Två avläsningar med 200 ms mellanrum, `direction: 0` | Pi- och kameratid ökar. Spelaren håller `59.50` stilla. |
| Saknad hemmapoäng | Nästa prov innehåller `home: null` | Kontakten är uppe medan hemmapoängen är okänd. |
| Sen kopia och reservväg | BLE får först `351` och sedan `350`. Wi-Fi får `351` igen. | Ingen äldre läsning ersätter `351`. Ny tidsmätning krävs vid byte av väg. |
| Osäker koppling | Rundresa över 100 ms eller inget användbart svar under en sekund | Markera synken som osäker. Klockan fortsätter inte att räknas från osäker tid. |
| Omstart | `timebaseId: "test-boot-2"`, `sampleId: 0` och ny monoton tid | Kassera den gamla klockmappningen. Aktiv manuell grafik släcks fortfarande på sin ursprungliga sluttid. |

Pi:n inventerades via etablerad SSH-anslutning den 22 december. Avläsaren kör och har en befintlig lokal konfigurationssida med kod och sessionskaka. Dess statusgränssnitt är HTTP och skiljer sig från kontraktet ovan. Nytt gränssnitt, BLE och parkoppling testas först med provdata. Fysisk Wi-Fi/BLE-övergång, bildsynk, automatiskt återval och två kamerors behörighet kräver det separata Pi-programmet, två telefoner och en avskild provmiljö.

## Bekräfta rollen i Courtside

En installation kan ge Courtside en map från Pi-id till publika Ed25519-nycklar som PEM genom `OGRAF_PI_PUBLIC_KEYS`. För varje anspråk hämtar den autentiserade kameran `POST /api/streams/:id/ograf/challenge` med valt `piId`. Den frågar Pi:n med exakt serverns `nonce` och skickar `piId`, `nonce`, `payload` och `signature` till `POST /api/streams/:id/ograf/authority`. Utmaningen är giltig i en minut och gäller en kamera, match och Pi. Serverns kvitto med `controlling` avgör vad spelaren får ta emot från kameran och vad kameravyn visar.

## Föreslaget BLE-GATT-kontrakt (#403)

Detta är ett kontrakt för samordning med det separata Pi-projektet, inte ett påstående om att Pi:n redan stöder det. Tjänsten har UUID `9A82F100-3C20-4D57-AF03-3B9E6C17A001`. Karaktäristiken `9A82F101-3C20-4D57-AF03-3B9E6C17A001` tar emot exakt 16 nya slumpbyte med write-with-response. Därefter läses `9A82F102-3C20-4D57-AF03-3B9E6C17A001`: UTF-8 JSON-envelope med Base64-fälten `payload` och `signature`, identisk med Wi-Fi. Payloadens `nonce` är Base64 av de 16 byten. Läsningen måste stödja hela JSON-svaret, inklusive GATT:s långa läsning. Pi:n måste isolera utmaning och svar per anslutning.

Klienten ansluter endast till vald parkopplings sparade CoreBluetooth-identifierare, verifierar signatur, enhetsidentitet och nonce och lämnar den verifierade avläsningen till samma mottagare som Wi-Fi. Varje anrop stänger anslutningen efter svar eller fem sekunders timeout. Nekad behörighet, avbrott och ogiltiga svar ger ingen avläsning. UUID:erna är offentliga och innehåller inga hemligheter. Fysisk funktion och hantering av långa läsningar kräver separat prov med Pi och iPhone.
