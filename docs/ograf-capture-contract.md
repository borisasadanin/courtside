# Bildmetadata från kameran

`COURTSIDE_CAMERA_GRAPHICS_TRIAL` är av som förval. Ett provbygge med värdet `YES`, en uttryckligen vald Pi och en schemalagd match kan begära kamerastyrd grafik vid start. Den sparade matchversionen styr spelarens läge. Fotografens knappar kräver dessutom serverbekräftad roll, rätt Pi-tidsbas och ett färskt bildankare.

Kamerans PTS mappas från värdklockan via den verifierade Pi-tidsbasen och matchens ursprung. Saknas en säker mappning skickas osynkad metadata utan matchankare. En separat VideoToolbox-session kodar H.264 i provvägen. Sessionen återanvänds för samma bildmått. SEI läggs före bildens NAL-enheter och provvägen skickar de komprimerade buffertarna till HaishinKit. Formatbeskrivning, timing och attachments följer med bufferten.

## Lokala resultat

- `bash camera/test-ograf-sei.sh` efter API-bygget läste 30 av 30 ankare i lokalt remuxad HLS med AAC.
- Kör `xcodegen generate` i `camera` och sedan `bash test-ograf-rtmp.sh -destination 'platform=iOS Simulator,name=iPhone 17 Pro'` därifrån med en installerad simulator som matchar destinationen. Det lokala provet gav 57 ankare genom VideoToolbox, HaishinKit, loopback-RTMP, FFmpeg/HLS och API-parsern. Det jämförde bildens PTS med matchankaret och kontrollerade de syntetiska poängen.

Den separata kodaren i provvägen använder sändningens ursprungliga bitrate. Kodfel kan ge tappade bilder. Belastning, adaptiv bitrate, ljudsynk och återhämtning över längre körning kräver fysisk verifiering i en avskild miljö före införande.
