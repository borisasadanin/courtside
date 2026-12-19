// Every word on the landing page, in Swedish and English. page.mjs lays them
// out; build.mjs writes public/index.html (en) and public/sv/index.html (sv).
//
// Numbers here follow docs/cost.md: 31 tokens/day base, ≈7 tokens per
// broadcast hour plus a quarter of an hour of standby, Personal 40 tokens/day ≈ 10 games a
// month. Change them there first.

export const sv = {
  theme: { light: "Ljust läge", dark: "Mörkt läge" },
  lang: "sv", path: "/sv/", other: { path: "/", label: "English", flag: "🇬🇧", code: "EN" },
  title: "Courtside – livesänd lagets matcher från mobilen",
  description: "Ett gratis basketprojekt från en pappa på läktaren. Sänd med iPhone, dela tittarkod och spara highlights. Svensk hosting från 15 €/månad exkl. moms.",
  locale: "sv_SE", image: "/og-image.png", imageAlt: "Courtside – livesändning för idrottsföreningar",
  nav: { top: "Courtside, till toppen", menu: "Huvudmeny", how: "Så funkar det", features: "Jämför", price: "Pris", faq: "Frågor", contact: "Kontakt", start: "Kom igång", lang: "Byt språk till engelska" },

  inst: {
    h: "Er Courtside", signout: "Logga ut", listH: "Era plattformar", empty: "Ni har ingen Courtside ännu. När den är skapad står er adress här, den som ni delar med alla som vill titta.",
    createH: "Starta en ny Courtside", display: "Föreningens namn", displayPh: "Föreningens fullständiga namn",
    expired: "Du har loggats ut, eftersom sidan inte använts på en stund eller inloggningen har gått ut. Inget nytt har skapats. Logga in igen, så finns det du skrev kvar.", expiredBtn: "Logga in igen",
    club: "Kortnamn", clubHint: "Små bokstäver och siffror. Blir er adress, kortnamn.apps.osaas.io, och namnet på tjänsterna i ert konto.",
    create: "Skapa", takes: "Tar oftast 4–6 minuter och sker helt automatiskt. Allt skapas i ert eget Liivo-konto och drar tokens därifrån.",
    dpa: 'Föreningen ansvarar för det som spelas in. Filmerna lagras hos Liivo Cloud i Stockholm, och Eyevinn behandlar dem åt er enligt <a href="https://www.liivo.ai/sv/dpa.html" target="_blank" rel="noopener">Liivos biträdesavtal</a>. Godkänn det för ert konto i Liivo-konsolen. <a href="/gdpr/">Mer om GDPR</a>',
    calmH: "Allt sker automatiskt.", calm: "Ni behöver inte göra något medan plattformen sätts upp. Det mesta av tiden går åt till att bygga er webbplats, och det är normalt att ett steg står still i flera minuter. Ni kan stänga sidan, installationen fortsätter ändå och syns under Era plattformar när den är klar. Går något fel säger vi till här, och tar då bort det som hann skapas.",
    failH: "Plattformen kunde inte skapas", cleaned: "Det som hann skapas i ert konto har tagits bort, så inget ligger kvar och drar tokens.",
    creating: "Skapar", steps: ["Kontrollerar namnet", "Lagring för inspelningar", "Åtkomst för sändningsmotorn", "Inställningar", "Webbplats och backend", "Bygger (flera minuter)", "Startar"],
    shareH: "Er adress, dela den med alla som vill titta", copy: "Kopiera",
    noOwn: "Er egen adress hann inte bli klar, så det här är plattformens tekniska adress. Dela den inte än: gå till Era plattformar och klicka på Skaffa egen adress.",
    shareNote: "Föräldrar, spelare och supportrar öppnar den i webbläsaren. Ingen app behövs. Där ser de livesändningar, highlights och alla sparade matcher.",
    codeNote: "Er uppsättningskod. Den visas bara nu, så skriv upp den.",
    nextH: "Nästa steg: välj två koder",
    adminCode: "Admin-kod:", adminCodeNote: "för er som hanterar inspelningar och lägger till kameror. Dela den inte med tittarna.",
    viewerCode: "Tittarkod:", viewerCodeNote: "för alla som bara ska titta på livesändningar och inspelningar. Dela den tillsammans med adressen.",
    openPins: "Öppna er plattform och välj koderna", back: "Tillbaka",
  },

  hero: {
    eyebrow: "Livesänd basket med en iPhone",
    h1: "Från min dotters lag. <span>Till ert.</span>",
    lead: "Jag är en basketfarsa som råkar vara streamingexpert. Jag byggde Courtside åt min dotters lag på fritiden. Nu har jag bestämt mig för att dela det med alla som vill sända sina matcher, så att fler familjer kan heja hemifrån.",
    gift: "Jag fortsätter att bygga nya funktioner. Allt jag gör i Courtside får ni använda gratis.",
    price: "Så fungerar kostnaden för hosting",
    cta: "Prova gratis", demo: "Se hur det funkar",
  },
  guest: {
    h: "Har ni fått highlights från en annan klubb?",
    p: "Sänd nästa match själva. Courtside är gratis för ert lag också. Ni står för hostingen.",
    cta: "Kom igång", cta2: "Så funkar det",
  },
  who: {
    eyebrow: "En gratis streamingplattform",
    intro: "En förälder sänder från läktaren med en iPhone. Familj och vänner öppnar lagets länk i webbläsaren. När matchen är slut ligger reprisen på samma sida.",
    features: [
      ["Alla funktioner ingår", "Ni får hela Courtside gratis, även de funktioner jag lägger till framöver."],
      ["Livesändning", "Följ matchen direkt. Spola tillbaka om ni missar ett anfall och hoppa sedan tillbaka till live."],
      ["Repriser och highlights", "Hela matchen sparas. Tryck på stjärnan i kameraappen för att spara ett klipp medan spelet fortsätter."],
      ["Integritet och GDPR", "Föreningen kan skydda matcher med tittarkod och bestämmer hur länge filmerna sparas."],
      ["Ingen betalvägg eller specialkamera", "Filma med en vanlig iPhone. Familjerna tittar utan att köpa matchpass eller skapa konto."],
      ["Prova gratis och avsluta när ni vill", "Testa med den hosting som ingår i startpotten. En betald hostingplan kan ni säga upp när som helst."],
    ],
    journey: 'Jag är nyfiken på hur många lag som kan få nytta av det här. <a href="https://github.com/borisasadanin/courtside/blob/master/CHANGELOG.md">Följ utvecklingen på GitHub</a> eller <a href="#kontakt">berätta vad ert lag saknar</a>.',
    h2: "Vad får ni ut av Courtside?",
    cards: [
      ["Familjer", "Följ barnens lag var ni än är. Se matchen live, spola tillbaka eller titta på höjdpunkterna när ni har tid."],
      ["Spelare", "Se hela matchen eller bara era highlights. Ni kan ladda ner klippen gratis och dela dem med en lagkompis eller någon i familjen."],
      ["Tränare", "Analysera matchen tillsammans med spelarna. Visa vad som fungerade och välj ut situationer ni vill träna mer på."],
      ["Föreningar", "Samla sändningar och repriser på en sida med er logga och era färger. Ni kan låta flera föräldrar turas om att filma."],
    ],
    films: ["Från läktaren till vardagsrummet", "Så sparar ni highlights", "Så kopplar ni kameran"],
  },
  own: {
    eyebrow: "När barn spelar", h2: "Hur fungerar GDPR och integritet?",
    lead: "En länk i lagchatten kan lätt skickas vidare. Slå på tittarkoden så räcker inte länken för att se matchen. Ni väljer vilka som får koden. Den gäller både live och i repris.",
    note: "Tänk på att separata klipplänkar kan öppnas av alla som får länken, utan kod.",
    more: "Vad behöver föreningen göra innan vi sänder?",
    text: "Ni behåller rättigheterna till era filmer och väljer vad ni sparar. Filmerna ligger på föreningens eget konto i Stockholm hos svenska Liivo Cloud.",
    gdpr: 'Tittarkoden är ett skydd, men kan spridas. Föreningen ansvarar för att bedöma rättslig grund, informera båda lagen och ta hänsyn till barn som inte ska synas. <a href="/gdpr/">Hämta mallar och skylt till hallen</a> eller läs <a href="https://www.imy.se/nyheter/imy-ger-vagledning-om-streaming-av-barn--och-ungdomsidrott/">IMY:s vägledning</a>.',
  },
  cmp: {
    h2: "Jämför med YouTube och Solidsport",
    sub: "Här jämför vi två vanliga alternativ. Andra plattformar och individuella avtal kan ha andra villkor.",
    head: ["Fråga", "Courtside", "Sociala medier (YouTube)", "Kommersiell lösning (Solidsport / Solidtango)"],
    rows: [
      ["Vem får titta?", "Ni delar tittarkoden. Ingen betalvägg för familjerna.", "Olistat kan ses av alla med länken. Privat kräver inbjudan.", "Inloggning och ofta betalning för match, pass eller abonnemang."],
      ["Vem äger filmen?", "Ni behåller era rättigheter. Inspelningarna ligger på ert konto.", "Ni behåller era rättigheter och ger YouTube en licens.", "Partnern behåller ägandet och ger rätt till distribution och marknadsföring."],
      ["GDPR och åtkomst", "Föreningen styr kod och radering. Svensk lagring. Delade klipplänkar saknar kod.", "Olistade länkar kan spridas vidare. Välj synlighet och bedöm behandlingen före publicering.", "Partnern har eget ansvar. Solidsport är biträde när de behandlar uppgifter åt partnern."],
      ["Highlights", "Direkt med ett tryck på stjärnan. Ingår.", "Klipp och höjdpunkter för sändningar som stöds.", "Stjärnknapp i Broadcaster-appen."],
      ["Spola tillbaka live", "Ja.", "Ja, med DVR aktiverat.", "Ja, med DVR aktiverat."],
      ["Utrustning", "En förälders vanliga iPhone. Ingen specialkamera.", "Mobil eller dator. Livesändning från mobilen kräver bland annat 50 prenumeranter.", "Mobil med iOS eller Android. Ingen specialkamera krävs."],
      ["Kostnad", "Alla nuvarande och kommande funktioner ingår. Hosting betalas separat.", "Gratis att publicera. Reklam kan visas.", "Priset för laget beror på avtalet. Tittare kan betala per match, via pass eller prenumeration."],
      ["Avsluta", "Inget Courtside-abonnemang. Säg upp betald hosting separat när ni vill.", "Ta bort filmer eller kanal. Inget abonnemang krävs för att publicera.", "Partneravtalet upphör 30 dagar efter bekräftad skriftlig uppsägning och slutbetalning. Egna villkor för tittare."],
    ],
    sources: "Källor och villkor",
  },
  price: {
    eyebrow: "Pris", h2: "Vad går pengarna till?",
    sub: "Courtside har vuxit från ett fritidsprojekt för ett lag till något jag vill dela med hela basketsverige. Jag tjänar inget på det. Ni betalar för servrar och lagring direkt till hostingföretaget, utan påslag från mig.",
    explain: [
      ["Gratis", "Hela streamingplattformen", "Livesändningar, inspelningar, highlights och alla nya funktioner ingår. Courtside tar inget betalt per lag, tittare eller film."],
      ["Hosting", "Till självkostnad för er förening", "Hos Liivo Cloud kostar Personal 15 €/mån exkl. moms, även mellan matcher. Vid tio matcher blir det 1,50 € per match i snitt. Extra kapacitet kan kosta mer."],
      ["Gratis uppdateringar", "Ett klick när det passar er", "När jag släpper en ny version väljer ni Uppdatera mellan matcherna. Liivo sköter installationen automatiskt."],
    ],
    plansH: "Se hostingplaner och räkna på era matcher",
    plansP: "Liivo mäter användningen i tokens. Planen styr kapaciteten, inte vilka funktioner ni får.",
    plans: {
      personal: { flag: "För ett lag", name: "Personal", price: "15", per: "€ / månad", vat: "exkl. moms", for: "För ett lag som sänder ett par matcher i veckan.", rows: [["Tokens per dygn", "40"]], cta: "Se Personal hos Liivo" },
      pro: { flag: "För fler lag", name: "Professional", price: "69", per: "€ / månad", vat: "exkl. moms", for: "För föreningen som sänder många matcher.", rows: [["Tokens per dygn", "300"]], cta: "Se Professional hos Liivo" },
    },
    calcExplain: "Sidan och lagringen använder cirka 31 tokens per dygn. Sändningen drar cirka 7 per timme plus en kvart efteråt.",

    calc: {
      h: "Hur mycket räcker planen till?", hint: "Dra i reglagen eller välj ett exempel.", presetsLabel: "Exempel",
      presets: ["Ett lag, hemmamatcher", "Några lag", "Hela föreningen"],
      matches: "Matcher per vecka", matchesHint: "Alla lag tillsammans, under säsong.",
      hours: "Sändningstid per match", hoursHint: "Med uppvärmning och periodvilor. Sändningsmotorn står redo en kvart efter matchen, det räknas in.",
      lead: "Ni behöver ungefär", unit: "tokens / månad", base: "Grund (alltid på)", live: "Sändning", ofPlan: ["av", "i planen"],
      reco: "Rekommenderad Liivo-plan", recoDefault: "Personal <em>15 €/mån</em>",
    },

    note: 'Uppskattning för 30 dagar med 5 % marginal vid val av plan. Kontot antas bara köra Courtside. <a href="https://www.liivo.ai/sv/#pricing">Se aktuella hostingpriser</a>.',
    host: "Kan vi hosta själva?",
    self: 'Ja, <a href="https://github.com/borisasadanin/courtside">källkoden är öppen</a>. Med egen hosting får ni själva hämta och installera uppdateringarna. Ni behöver fortfarande servrar och lagring, och det krävs anpassningar för att ersätta Liivos tjänster. För de flesta lag skulle jag välja Liivo och lägga tiden på basketen.',
    stop: "Hur avslutar vi?",
    cancel: 'Courtside har inget abonnemang. En betald hostingplan hos Liivo förnyas automatiskt tills ni säger upp den. Ni kan säga upp den när som helst och har kvar den perioden ut. Att ta bort Courtside avslutar inte planen. Spara det ni vill behålla före radering. <a href="https://www.liivo.ai/sv/terms.html">Liivos villkor</a>.',
  },
  how: {
    eyebrow: "Kom igång", h2: "Prova på nästa träning",
    steps: [
      ["Skapa ett gratis hostingkonto", "Liivo Cloud är den svenska molntjänsten där er matchsida och era filmer finns. Välj Basic. Ni får 100 tokens att prova med utan betalt abonnemang."],
      ["Koppla Courtside till kontot", "Logga in här med ert hostingkonto. Ange föreningens namn och välj Skapa. Efter ungefär 4–6 minuter kan ni välja administratörskod och tittarkod."],
      ["Ladda ner kameraappen gratis", 'Hämta <a href="/app/">Courtsides kameraapp via TestFlight</a> på en iPhone med iOS 16 eller senare. Välj Lägg till kamera på matchsidan och skanna QR-koden i appen.'],
      ["Börja sända live", "Tryck på Sänd. Skicka länken och tittarkoden till någon som kan testa hemifrån. Prova att spara en highlight och se reprisen efteråt."],
    ],
    cta: "Skapa gratis hostingkonto", login: "Logga in med Liivo",
    small: "Liivo kräver ett kort innan ni publicerar. Kortet kostar inget att lägga till. Starta nära träningen eftersom sidan använder tokens även när ni inte sänder.",
  },
  faq: {
    h2: "Frågor från läktaren",
    items: [
      ["Måste familjerna ha en app eller ett konto?", "Nej. De öppnar länken i webbläsaren och skriver in tittarkoden om ni har aktiverat den. Det fungerar på mobil, surfplatta och dator."],
      ["Kan flera föräldrar turas om att filma?", 'Ja. Skicka en egen kamerainbjudan till varje förälder. De öppnar länken på sin iPhone och anger koden. Varje inbjudan kan användas en gång och gäller i tre dagar.'],
      ["Vad händer om vi missar början?", "Ni kan spola tillbaka medan matchen pågår och hoppa tillbaka till live när ni vill. Efteråt finns matchen som repris."],
      ["Behöver vi köpa någon utrustning?", "En vanlig iPhone och bra wifi eller mobiltäckning räcker för att sända. Ett stativ hjälper. Tittarna använder webbläsaren, även på Android."],
      ["Hur mycket kan vi spara?", 'Courtside tar inget extra för fler filmer. Utrymmet beror på er hosting. Det finns ingen automatisk backup av matchfilmerna. <a href="/data/">Så tar ni hand om era inspelningar</a>.'],
      ["Kan motståndarna få sina highlights?", "Ja. Spara deras klipp med stjärnan och ge ledaren koden till matchens gästyta. Gästklippen tas bort efter två veckor."],
      ["Vem står bakom?", 'Jag byggde Courtside åt min dotters basketlag och delar det gratis på fritiden. Courtside är inget bolag. Eyevinn Technology AB ansvarar för den här webbplatsen och kameraappen och driver Liivo Cloud. <a href="/integritet/">Läs om integritet och ansvar</a>.'],
    ],
  },

  contact: {
    eyebrow: "Kontakt", h2: "Hör av er",
    sub: "Har ni frågor, önskemål om nya funktioner eller vill ha hjälp att komma igång? Skriv några rader så svarar vi så snart vi kan.",
    name: "Namn", email: "E-post", club: "Förening", optional: "frivilligt", message: "Meddelande",
    hp: "Lämna det här fältet tomt", send: "Skicka", privacy: "Vi använder bara uppgifterna för att svara er.",
    doneH: "Tack, meddelandet är skickat!", doneP: "Ni får ett kvitto till e-postadressen ni angav, och vi svarar så fort vi kan.",
  },

  end: {
    h2: "Sänd nästa match live. Prova gratis.",
    sub: "Med Liivo Basic får ni 100 tokens att prova med. Det räcker normalt till en match om ni startar samma dag.",
    cta: "Prova med laget", cta2: "Kontakta oss",
  },

  foot: {
    runs: "Courtside körs på", oss: "Öppen källkod (Apache-2.0)",
    links: [["/data/", "Era filmer"], ["/gdpr/", "GDPR"], ["/integritet/", "Integritet"], ["/support/", "Support"]],
  },

  film: { play: "Spela filmen" },
  filmA: {
    aria: "Animation: en mobil på stativ startar en sändning och matchen visas live i webbläsaren",
    c1: "En mobil på stativet. En knapp.", c2: "Live i webbläsaren. Hela familjen tittar, var de än är.",
    c3: "Spola tillbaka. Hoppa till live.", c4: "Slutsignal: hela matchen sparad som repris.",
    rec: "SÄNDER", domain: "dinforening.se", watching: "tittar",
    grandma: "Mormor i Luleå", dad: "Pappa på jobbet", player: "Skadad spelare", backToLive: "Tillbaka till live",
    saved: "Matchen är sparad", m1: "Hemma – Borta", m1d: "Idag · 1:52:10", m2: "Seriematch", m2d: "Lör 18 okt", m3: "Cup, final", m3d: "Sön 5 okt",
  },
  filmB: {
    aria: "Animation: den som filmar trycker på stjärnan, klippet dyker upp i highlightlistan och visas i pausen",
    c1: "Något bra händer.", c2: "Tryck på stjärnan.", c3: "Klippet går att se direkt.", c4: "I pausen rullar matchens highlights. En signal när spelet är igång igen.",
    saved: "Klipp sparat", highlights: "Highlights", clip: "Trepoängare", justNow: "just nu", h1: "Block, #7", h2: "Snabbt anfall",
    sign: "Periodvila · matchen fortsätter snart", chime: "Spelet är igång",
  },
  filmC: {
    aria: "Animation: inloggning, val av namn, föreningens adress blir klar, mobilen skannar en QR-kod och kopplas",
    c1: "Logga in med ert Liivo-konto.", c2: "Välj ett namn. Klicka på Skapa.", c3: "Några minuter senare: er egen adress.", c4: "Skanna koden med mobilen. Klart.",
    t1: "Starta er Courtside", signin: "Logga in med Liivo", t2: "Föreningens namn", club: "Hornets Basket", create: "Skapa",
    t3: "Skapar Hornets Basket", k1: "Lagring", k2: "Inställningar", k3: "Webbplats", k4: "Er adress är klar",
    address: "hornets.apps.osaas.io", t4: "Lägg till kamera", paired: "Kopplad",
  },
};

export const en = {
  theme: { light: "Light mode", dark: "Dark mode" },
  lang: "en", path: "/", other: { path: "/sv/", label: "Svenska", flag: "🇸🇪", code: "SV" },
  title: "Courtside – livestream your team's games from a phone",
  description: "Free basketball streaming software built by a dad for his daughter’s team. Stream from an iPhone, use a viewer PIN and save highlights. Swedish hosting from €15/month excluding VAT.",
  locale: "en_GB", image: "/og-image-en.png", imageAlt: "Courtside – live streaming for sports clubs",
  nav: { top: "Courtside, back to top", menu: "Main menu", how: "How it works", features: "Compare", price: "Pricing", faq: "FAQ", contact: "Contact", start: "Get started", lang: "Switch language to Swedish" },

  inst: {
    h: "Your Courtside", signout: "Sign out", listH: "Your platforms", empty: "You don't have a Courtside yet. Once it is created, your address shows here, the one you share with everyone who wants to watch.",
    createH: "Start a new Courtside", display: "Club name", displayPh: "Your club's full name",
    expired: "You have been signed out, because the page was idle for a while or the sign-in ran out. Nothing new was created. Sign in again and what you typed will still be there.", expiredBtn: "Sign in again",
    club: "Short name", clubHint: "Lowercase letters and digits. Becomes your address, shortname.apps.osaas.io, and names the services in your account.",
    create: "Create", takes: "Usually takes 4–6 minutes and runs on its own. Everything is created in your own Liivo account and uses tokens from it.",
    dpa: 'Your club is responsible for what it records. The videos are stored by Liivo Cloud in Stockholm, and Eyevinn processes them for you under <a href="https://www.liivo.ai/dpa.html" target="_blank" rel="noopener">Liivo\'s data processing agreement</a>. Accept it for your account in the Liivo console. <a href="/en/gdpr/">More on GDPR</a>',
    calmH: "Everything happens automatically.", calm: "You don't need to do anything while the platform is set up. Most of the time goes into building your website, and it is normal for a step to sit still for several minutes. You can close this page, the installation carries on and shows under Your platforms when it is done. If something goes wrong we say so here, and remove whatever had been created.",
    failH: "The platform could not be created", cleaned: "Whatever had been created in your account has been removed, so nothing is left behind using tokens.",
    creating: "Creating", steps: ["Checking the name", "Storage for recordings", "Access for the streaming engine", "Settings", "Website and backend", "Building (several minutes)", "Starting"],
    shareH: "Your address, share it with everyone who wants to watch", copy: "Copy",
    noOwn: "Your own address wasn't ready in time, so this is the platform's technical address. Don't share it yet: go to Your platforms and click Get your own address.",
    shareNote: "Parents, players and supporters open it in their browser. No app needed. There they watch live games, highlights and every saved game.",
    codeNote: "Your setup code. It is only shown now, so write it down.",
    nextH: "Next: choose two codes",
    adminCode: "Admin code:", adminCodeNote: "for those who manage recordings and add cameras. Don't share it with viewers.",
    viewerCode: "Viewer code:", viewerCodeNote: "for everyone who only watches live games and recordings. Share it along with the address.",
    openPins: "Open your platform and choose the codes", back: "Back",
  },

  hero: {
    eyebrow: "Built in Sweden · Stream basketball from an iPhone",
    h1: "From my daughter’s team. <span>To yours.</span>",
    lead: "I’m a basketball dad who happens to be a streaming expert. I built Courtside for my daughter’s team in my spare time. Now I’ve decided to share it with anyone who wants to stream their games so more families can cheer from home.",
    gift: "I keep adding new features. It’s my hobby, and I’m sharing all of it for free.",
    price: "What does hosting cost?",
    cta: "Try it free", demo: "See how it works",
  },
  guest: {
    h: "Did another club send you highlights?",
    p: "Stream your next game yourself. Courtside is free for your team too. You just pay for hosting.",
    cta: "Get started", cta2: "How it works",
  },
  who: {
    eyebrow: "A free streaming platform",
    intro: "One parent streams the game from the stands with an iPhone. Family and friends open the team’s link in their browser. When the game ends, the replay is right there on the same page.",
    features: [
      ["Every feature is free", "You get the whole platform, including every new feature I add."],
      ["Live streaming", "Watch as the game happens. If you miss a play, rewind and jump back to live whenever you like."],
      ["Recordings and highlights", "The whole game is saved. Tap the star in the camera app to save a highlight while play continues."],
      ["Privacy and GDPR", "Your club can protect games with a viewer code and decide how long to keep the recordings."],
      ["No paywalls or special hardware", "Use an ordinary iPhone. Families can watch without buying a pass or creating an account."],
      ["Try it free. Cancel anytime.", "Your hosting account comes with free credit to try Courtside. You can cancel a paid hosting plan at any time."],
    ],
    journey: 'I’d love to see how many teams can use this. <a href="https://github.com/borisasadanin/courtside/blob/master/CHANGELOG.md">Follow my journey on GitHub</a> (in Swedish) or <a href="#kontakt">tell me what your team needs</a>.',
    h2: "Everybody benefits",
    cards: [
      ["Families", "Follow your child’s team from anywhere. Watch live, rewind to a play you missed or catch up on the highlights after the game."],
      ["Players", "Watch the full game or just the highlights. You can download clips for free and share them with a teammate, a friend or someone in your family."],
      ["Coaches", "Analyse the game with your players. Show them what worked and pick out a few plays to work on at the next practice."],
      ["Clubs", "Keep live games and replays on one page with your club’s colours and logo. Invite parents to take turns filming throughout the season."],
    ],
    films: ["From the sidelines to the sofa", "How to save highlights", "How to connect your camera"],
  },
  own: {
    eyebrow: "When children play", h2: "What about GDPR and privacy?",
    lead: "It’s easy to forward a link from the team chat. With a viewer code enabled, the link alone won’t open the game. You set the code and decide who gets it for live games and replays.",
    note: "A separate link to a shared clip works without a code. Anyone with that link can watch the clip.",
    more: "What should our club do before streaming?",
    text: "Your club keeps the rights to its footage and decides what to keep or delete. Swedish provider Liivo Cloud stores the recordings in your club’s own account in Stockholm.",
    gdpr: 'A viewer code helps protect access, but people can pass it on. Your club must identify a lawful basis for processing, inform both teams and make arrangements for children who need to stay off camera. <a href="/en/gdpr/">Get the templates and gym sign</a> or read the <a href="https://www.imy.se/nyheter/imy-ger-vagledning-om-streaming-av-barn--och-ungdomsidrott/">Swedish privacy authority’s guidance (in Swedish)</a>.',
  },
  cmp: {
    h2: "Compare Courtside with YouTube and Solidsport",
    sub: "These are two common alternatives. Other platforms and individual agreements may have different terms.",
    head: ["Question", "Courtside", "Social media (YouTube)", "Commercial service (Solidsport / Solidtango)"],
    rows: [
      ["Who can watch?", "You share the viewer code. Families watch for free.", "Anyone with the link can watch an unlisted video. Private videos require an invitation.", "Viewers sign in and often pay for a game, pass or subscription."],
      ["Who owns the footage?", "You keep your rights. Recordings stay in your account.", "You keep your rights and grant YouTube a licence.", "The partner keeps ownership and grants rights to distribute and promote the footage."],
      ["GDPR and access", "Your club manages the code and deletes footage. Storage in Sweden. Shared clip links work without a code.", "Anyone can forward an unlisted link. Check visibility settings and assess how personal data will be processed before publishing.", "The partner has its own responsibilities. Solidsport acts as a processor when handling personal data on the partner’s behalf."],
      ["Highlights", "Tap the star to save a highlight instantly. Included.", "Clips and highlights for eligible streams.", "Star button in the Broadcaster app."],
      ["Rewind during a game", "Yes.", "Yes, with DVR enabled.", "Yes, with DVR enabled."],
      ["Equipment", "A parent’s everyday iPhone. No special camera.", "Phone or computer. Mobile streaming requires at least 50 subscribers, among other conditions.", "An iPhone or Android phone. No special camera required."],
      ["Cost", "All current and future features included. Hosting is separate.", "Free to publish. Ads may appear.", "Team pricing depends on the agreement. Viewers can pay per game, buy a pass or subscribe."],
      ["Cancellation", "No Courtside subscription. Cancel paid hosting separately at any time.", "Delete videos or the channel. No subscription needed to publish.", "Partners give written notice. The agreement ends 30 days after confirmation of receipt and final payment. Separate terms apply to viewers."],
    ],
    sources: "Sources and terms",
  },
  price: {
    eyebrow: "Pricing", h2: "Where does the money go?",
    sub: "I started this as a hobby for my daughter’s team. Now I’d like to see how far we can take it. I don’t earn anything from Courtside. Your club pays the hosting company directly for servers and storage. I don’t add a markup.",
    explain: [
      ["Free", "The complete streaming platform", "Live streaming, recordings, highlights and every feature I release are yours for free. Courtside charges nothing per team, viewer or video."],
      ["Hosting", "At cost, with no markup", "Liivo Cloud’s Personal plan costs €15 a month excluding VAT, even between games. At ten games a month, that’s €1.50 per game. Extra capacity may cost more."],
      ["Free updates", "One click when you’re ready", "When I release a new version, choose Update between games. Liivo installs it for you automatically."],
    ],
    plansH: "Compare hosting plans and estimate your usage",
    plansP: "Liivo measures usage in tokens. Your plan sets the capacity. Every plan includes every Courtside feature.",
    plans: {
      personal: { flag: "One team", name: "Personal", price: "15", per: "€ / month", vat: "excl. VAT", for: "For a team streaming a couple of games a week.", rows: [["Tokens per day", "40"]], cta: "View Personal on Liivo" },
      pro: { flag: "Multiple teams", name: "Professional", price: "69", per: "€ / month", vat: "excl. VAT", for: "For clubs streaming a busy schedule of games.", rows: [["Tokens per day", "300"]], cta: "View Professional on Liivo" },
    },
    calcExplain: "The site and storage use about 31 tokens a day. Streaming uses about 7 tokens an hour, including the 15 minutes the service runs after each game.",

    calc: {
      h: "How far does the plan go?", hint: "Drag the sliders or pick an example.", presetsLabel: "Examples",
      presets: ["One team, home games", "A few teams", "The whole club"],
      matches: "Games per week", matchesHint: "All teams combined, in season.",
      hours: "Streaming time per game", hoursHint: "Including warm-up and breaks. The streaming engine stays on standby for 15 minutes after the game, and that's included.",
      lead: "You need about", unit: "tokens / month", base: "Base (always on)", live: "Streaming", ofPlan: ["of", "in the plan"],
      reco: "Recommended Liivo plan", recoDefault: "Personal <em>€15/month</em>",
    },

    note: 'Estimate for 30 days, with a 5% buffer when choosing a plan. Assumes Courtside is the only service running on the account. <a href="https://www.liivo.ai/#pricing">Check current hosting prices</a>.',
    host: "Can we host it ourselves?",
    self: 'Yes. <a href="https://github.com/borisasadanin/courtside">Courtside is open source</a>. With your own setup you lose the automatic installation of updates. You’ll need to download and install each release yourself. You still pay for servers and storage, and replacing Liivo’s services takes some development work. For most teams, I’d stick with Liivo.',
    stop: "How do we cancel?",
    cancel: 'Courtside has no subscription. Paid Liivo hosting plans renew automatically until you cancel. You can cancel at any time and keep your plan until the end of the billing period. Deleting Courtside does not cancel your plan. Save anything you want to keep before deleting it. <a href="https://www.liivo.ai/terms.html">Liivo’s terms</a>.',
  },
  how: {
    eyebrow: "Get started", h2: "Try it during your next practice",
    steps: [
      ["Create a free hosting account", "Liivo Cloud is the Swedish hosting provider that runs your team’s site and stores your videos. Choose Basic for 100 free tokens to try it out. No paid plan required."],
      ["Connect Courtside to your hosting account", "Sign in here with that account, enter your club’s name and select Create. In about 4–6 minutes you can choose an admin code and a viewer code."],
      ["Download the free recording app", 'Get the <a href="/en/app/">Courtside camera app via TestFlight</a> on an iPhone with iOS 16 or later. Select Add camera on your team’s site and scan the QR code with the app.'],
      ["Start streaming live", "Tap Go live and send the link and viewer code to someone at home. Try saving a highlight and watch the replay together afterwards."],
    ],
    cta: "Create a free hosting account", login: "Sign in with Liivo",
    small: "Liivo asks for a card before you publish. Adding it is free. Set up close to practice time because the site uses tokens even when you’re not streaming.",
  },
  faq: {
    h2: "Questions from the stands",
    items: [
      ["Do families need an app or an account?", "No. Open the link in a browser and enter the viewer code if the club has set one. You can watch on a phone, tablet or computer."],
      ["Can different parents take turns filming?", 'Yes. Send each parent their own camera invitation. They open the link on their iPhone and enter the code. Each invitation works once and expires after three days.'],
      ["What if I miss the start?", "You can rewind while the game is still on and jump back to live whenever you like. Afterwards you can watch the replay."],
      ["Do we need to buy equipment?", "An ordinary iPhone and a good Wi-Fi or mobile connection are enough to stream. A tripod helps. Viewers watch in a browser, including on Android."],
      ["How much can we store?", 'Courtside doesn’t charge extra for more recordings. Capacity depends on your hosting. Game footage isn’t backed up automatically. <a href="/en/data/">How to look after your recordings</a>.'],
      ["Can the other team get their highlights?", "Yes. Tap the star to save their clips and give their coach the code for the game’s guest area. Guest clips are deleted after two weeks."],
      ["Who’s behind Courtside?", 'I built Courtside for my daughter’s basketball team. I work on it in my spare time and share it for free. Courtside isn’t a company. Eyevinn Technology AB is responsible for this website and the camera app and runs Liivo Cloud. <a href="/en/privacy/">Read about privacy and responsibilities</a>.'],
    ],
  },

  contact: {
    eyebrow: "Contact", h2: "Get in touch",
    sub: "Questions, ideas for new features, or want help getting started? Write a few lines and we'll get back to you as soon as we can.",
    name: "Name", email: "Email", club: "Club", optional: "optional", message: "Message",
    hp: "Leave this field empty", send: "Send", privacy: "We only use these details to reply to you.",
    doneH: "Thanks, your message is on its way!", doneP: "You'll get a receipt at the email address you gave, and we'll reply as soon as we can.",
  },

  end: {
    h2: "Go live at your next game. Try it free.",
    sub: "Liivo Basic includes 100 tokens once. Start close to game day so you have enough left to stream.",
    cta: "Try with your team", cta2: "Contact us",
  },

  foot: {
    runs: "Courtside runs on", oss: "Open source (Apache-2.0)",
    links: [["/en/data/", "Your videos"], ["/en/gdpr/", "GDPR"], ["/en/privacy/", "Privacy"], ["/en/support/", "Support"]],
  },

  film: { play: "Play film" },
  filmA: {
    aria: "Animation: a phone on a tripod starts a stream and the game appears live in a browser",
    c1: "A phone on a tripod. One button.", c2: "Live in any browser. The whole family watches, wherever they are.",
    c3: "Rewind. Jump back to live.", c4: "Final buzzer: the whole game saved as a replay.",
    rec: "LIVE", domain: "yourclub.com", watching: "watching",
    grandma: "Grandma, 300 km away", dad: "Dad at work", player: "Injured player", backToLive: "Back to live",
    saved: "Game saved", m1: "Home – Away", m1d: "Today · 1:52:10", m2: "League game", m2d: "Sat 18 Oct", m3: "Cup final", m3d: "Sun 5 Oct",
  },
  filmB: {
    aria: "Animation: the person filming taps the star, the clip appears in the highlight list and plays during the break",
    c1: "Something great happens.", c2: "Tap the star.", c3: "Ready to watch right away.", c4: "Breaks play the game's highlights. A chime when play is back on.",
    saved: "Clip saved", highlights: "Highlights", clip: "Three-pointer", justNow: "just now", h1: "Block, #7", h2: "Fast break",
    sign: "Break · game resumes soon", chime: "Play is back on",
  },
  filmC: {
    aria: "Animation: sign in, choose a name, the club's address is ready, the phone scans a QR code and pairs",
    c1: "Sign in with your Liivo account.", c2: "Choose a name. Click Create.", c3: "A few minutes later: your own address.", c4: "Scan the code with the phone. Done.",
    t1: "Start your Courtside", signin: "Sign in with Liivo", t2: "Club name", club: "Hornets Basketball", create: "Create",
    t3: "Creating Hornets Basketball", k1: "Storage", k2: "Settings", k3: "Website", k4: "Your address is ready",
    address: "hornets.apps.osaas.io", t4: "Add camera", paired: "Paired",
  },
};
