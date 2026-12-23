// Courtside landing page: price calculator and installer. Strings come from T,
// keyed by the page's <html lang>, so the Swedish and English pages share this file.

var T = ({
  sv: {
    locale: "sv-SE", perMonth: " €/mån",
    reco: function (m, pm, pct) { return "Ungefär " + m + " matcher i månaden, runt " + pm + " € per match. Ni använder omkring " + pct + " % av planens tokens."; },
    recoPeak: " Sänder ni bara så mycket under delar av säsongen kan Personal med extra tokens under toppveckorna vara ett alternativ.",
    recoBig: " Behöver ni mer kapacitet? Kontakta Liivo Cloud för en offert.",
    flagClub: "För stora föreningar", flagFits: "Passar er",
    error: function (s) { return "Något gick fel (" + s + ")."; },
    yourCourtside: "Er Courtside", toYourCourtside: "Till er Courtside",
    plan: "Plan: ", tokensLeft: " tokens kvar", unknown: "Okänt",
    status: { running: ["Igång", "ok"], building: ["Bygger", ""], failed: ["Fel vid bygge", "bad"], installing: ["Installeras", ""] },
    renew: "Förnya åtkomst", renewTitle: "Sändningsmotorns åtkomst gäller i 90 dagar. Förnya innan den går ut.",
    renewing: "Förnyar…", renewed: "Förnyad",
    reset: "Glömt admin-koden?", resetTitle: "Ger en ny uppsättningskod. Tittarkoden och alla inspelningar finns kvar.",
    resetConfirm: "Du får en ny uppsättningskod och väljer en ny admin-kod. Tittarkoden och alla inspelningar finns kvar. Sidan är nere någon minut medan den startar om.",
    resetting: "Återställer…", resetDone: "Återställd",
    resetNote: function (c) { return "Ny uppsättningskod: " + c + ". Öppna er sida om en minut och välj en ny admin-kod."; },
    repair: "Reparera", repairTitle: "Om sidan inte startar för att dess inställningar har försvunnit. Inspelningarna finns kvar.",
    repairConfirm: "Skriver tillbaka plattformens inställningar och startar om den. Inspelningar, tittarkod, kameror och utseende finns kvar. Du får en ny uppsättningskod och väljer en ny admin-kod. Sidan är nere några minuter.",
    repairing: "Reparerar…", repairDone: "Reparerad",
    repairNote: function (c) { return "Ny uppsättningskod: " + c + ". Öppna er sida om några minuter och välj en ny admin-kod. Namnet kan du ändra under Utseende i adminvyn."; },
    open: "Öppna", remove: "Ta bort", removing: "Tar bort…",
    removeConfirm: function (c) { return "Det här tar bort " + c + " och ALLA inspelningar. Det går inte att ångra. Ett eventuellt hostingabonnemang hos Liivo Cloud måste ni säga upp separat.\n\nSkriv " + c + " för att bekräfta."; },
    version: function (v) { return v ? "Version " + v : "Utan fast version"; },
    upgradeNote: function (v) { return "Version " + v + " finns."; }, whatsNew: "Vad är nytt",
    upgrade: function (v) { return "Uppdatera till " + v; }, upgrading: "Startar…",
    repairSportalong: "Använder klubben SportAlong behöver ni sedan dela lagens inbjudningar på nytt och ge lagledarna nya koder.",
    sportalong: "Plattformen anmäls till tittarappen SportAlong. Klubbens namn, adress, kontakt, version och funktioner skickas dit. Inga lag, matcher eller filmer. Inget syns i appen förrän ni själva väljer det och SportAlong har godkänt klubben.",
    upgradeConfirm: function (v) { return "Courtside uppdateras till " + v + ". Sidan är nere några minuter medan den byggs om, så gör det inte under en match. Inspelningar, koder och inställningar finns kvar."; },
    upgradeStarted: function (v) { return "Uppdateringen till " + v + " är igång. Sidan är tillbaka om några minuter."; },
    auth: {
      denied: "Du tackade nej till att ge Courtside åtkomst, så inget har skapats på ditt konto hos Liivo Cloud. Courtside behöver åtkomsten för att kunna starta tjänsterna åt er. Ändrar du dig går det bra att försöka igen.",
      failed: "Inloggningen hos Liivo Cloud blev inte klar, kanske för att den tog för lång tid. Försök igen.",
      unavailable: "Vi når inte Liivo Cloud just nu. Försök igen om en stund.",
      signedout: "Du är utloggad från Courtside. Du kan fortfarande vara inloggad på Liivo Cloud i den här webbläsaren, och då släpps du in direkt nästa gång. Delar du datorn med andra, logga ut även på cloud.liivo.ai."
    },
    free: function (d) { return "✓ " + d + " är ledig"; }, checking: "Kontrollerar adressen…",
    taken: function (d) { return d + " är redan tagen. Välj ett annat kortnamn."; },
    tooLong: function (n) { return "Högst " + n + " tecken i ert konto, annars får ni ingen egen adress."; },
    shareLabel: "Adress att dela med tittarna", copied: "Kopierad",
    techLabel: "Teknisk adress, dela den inte med tittarna",
    techNote: function (d) { return "Plattformen har ingen egen adress ännu. Ge den " + d + ", så får tittarna en adress som är lätt att komma ihåg."; },
    getOwn: function (d) { return "Skaffa egen adress: " + d; }, gettingOwn: "Kopplar adressen…",
    gotOwn: "Klart. Adressen kan behöva en minut innan den svarar.",
    done: "Klart!", needName: "Skriv föreningens namn.",
    elapsed: function (t) { return "Har pågått " + t + " · brukar ta 4–6 minuter"; },
    slowNote: "Det tar längre tid än vanligt, men installationen pågår fortfarande. Ni behöver inte göra något.",
    retrying: "Första bygget gick inte igenom, så vi bygger om automatiskt. Det tar några minuter extra. Ni behöver inte göra något.",
    lostContact: "Tappade kontakten med sidan en stund. Installationen fortsätter hos Liivo Cloud, vi försöker nå den igen…",
    stepNote: {
      check: "Kontrollerar att namnet och adressen är lediga.",
      storage: "Startar lagringen för inspelningar och inställningarna. Det tar oftast en till två minuter.",
      token: "Ger sändningsmotorn åtkomst till ert konto.",
      config: "Sparar inställningarna för er plattform.",
      app: "Skapar webbplatsen och backend.",
      build: "Liivo Cloud hämtar koden och bygger er webbplats. Det är det längsta steget, oftast två till fyra minuter.",
      online: "Startar webbplatsen och kopplar på er adress. Snart klart."
    },
    reason: {
      taken: "Välj ett annat kortnamn och försök igen.",
      source: "Det här kontot kan inte installera Courtside ännu. Kontakta oss på sales@eyevinn.se så hjälper vi er.",
      build: "Det berodde troligen på en tillfällig störning hos Liivo Cloud. Vänta några minuter och försök igen med samma namn. Händer det igen, kontakta oss på sales@eyevinn.se.",
      slow: "Liivo Cloud var ovanligt långsamt. Vänta några minuter och försök igen med samma namn.",
      unreachable: "Vi nådde inte Liivo Cloud. Vänta några minuter och försök igen med samma namn.",
      signin: "Åtkomsten till ert konto gick ut. Logga ut, logga in igen och försök på nytt.",
      unknown: "Försök igen om en stund. Händer det igen, kontakta oss på sales@eyevinn.se och berätta vilket kortnamn ni valde.",
      lost: "Vi tappade bort installationen, troligen för att den här sidan startades om. Titta under Era plattformar om den finns där. Annars, försök igen."
    },
    tryAgain: "Försök igen",
    badShortName: "Kortnamnet ska vara 3–21 små bokstäver eller siffror och börja med en bokstav.",
    contact: {
      sending: "Skickar…",
      name: "Skriv ert namn.", email: "Skriv en giltig e-postadress.", message: "Skriv lite mer, minst tio tecken.",
      rate: "Ni har skickat flera meddelanden på kort tid. Vänta en stund och försök igen.",
      failed: "Det gick inte att skicka just nu. Försök igen om en stund, eller mejla sales@eyevinn.se."
    }
  },
  en: {
    locale: "en-GB", perMonth: " €/month",
    reco: function (m, pm, pct) { return "About " + m + " matches a month, around " + pm + " € per match. You would use about " + pct + " % of the plan's tokens."; },
    recoPeak: " If you only stream this much part of the season, consider Personal with extra tokens for busy weeks.",
    recoBig: " For more capacity, ask Liivo Cloud for a quote.",
    flagClub: "For large clubs", flagFits: "Fits you",
    error: function (s) { return "Something went wrong (" + s + ")."; },
    yourCourtside: "Your Courtside", toYourCourtside: "Go to your Courtside",
    plan: "Plan: ", tokensLeft: " tokens left", unknown: "Unknown",
    status: { running: ["Running", "ok"], building: ["Building", ""], failed: ["Build failed", "bad"], installing: ["Installing", ""] },
    renew: "Renew access", renewTitle: "The broadcast engine's access lasts 90 days. Renew it before it runs out.",
    renewing: "Renewing…", renewed: "Renewed",
    reset: "Forgot the admin code?", resetTitle: "Gives you a new setup code. The viewer code and all recordings stay.",
    resetConfirm: "You get a new setup code and choose a new admin code. The viewer code and all recordings stay. The site is down for a minute while it restarts.",
    resetting: "Resetting…", resetDone: "Reset",
    resetNote: function (c) { return "New setup code: " + c + ". Open your site in a minute and choose a new admin code."; },
    repair: "Repair", repairTitle: "For when the site no longer starts because its settings are gone. Recordings stay.",
    repairConfirm: "Writes the platform's settings back and restarts it. Recordings, viewer code, cameras and look stay. You get a new setup code and choose a new admin code. The site is down for a few minutes.",
    repairing: "Repairing…", repairDone: "Repaired",
    repairNote: function (c) { return "New setup code: " + c + ". Open your site in a few minutes and choose a new admin code. You can change the name under Appearance in the admin view."; },
    open: "Open", remove: "Remove", removing: "Removing…",
    removeConfirm: function (c) { return "This removes " + c + " and ALL recordings. It cannot be undone. If you have a paid Liivo Cloud hosting plan, cancel it separately.\n\nType " + c + " to confirm."; },
    version: function (v) { return v ? "Version " + v : "No fixed version"; },
    upgradeNote: function (v) { return "Version " + v + " is out."; }, whatsNew: "What's new",
    upgrade: function (v) { return "Update to " + v; }, upgrading: "Starting…",
    repairSportalong: "If your club uses SportAlong, you then need to share the team invitations again and give team leaders new codes.",
    sportalong: "The platform registers with the viewer app SportAlong. Your club's name, address, contact, version and features are sent there. No teams, matches or videos. Nothing shows in the app until you choose it and SportAlong has approved your club.",
    upgradeConfirm: function (v) { return "Courtside is updated to " + v + ". The site is down for a few minutes while it is rebuilt, so don't do it during a match. Recordings, codes and settings stay."; },
    upgradeStarted: function (v) { return "The update to " + v + " has started. The site is back in a few minutes."; },
    auth: {
      denied: "You declined to give Courtside access, so nothing was created in your Liivo Cloud account. Courtside needs that access to start the services for you. If you change your mind, just try again.",
      failed: "Signing in with Liivo Cloud didn't finish, perhaps because it took too long. Please try again.",
      unavailable: "We can't reach Liivo Cloud right now. Please try again in a moment.",
      signedout: "You are signed out of Courtside. You may still be signed in to Liivo Cloud in this browser, in which case you are let straight in next time. If you share this computer, sign out at cloud.liivo.ai too."
    },
    free: function (d) { return "✓ " + d + " is free"; }, checking: "Checking the address…",
    taken: function (d) { return d + " is already taken. Choose another short name."; },
    tooLong: function (n) { return "At most " + n + " characters in your account, or you get no address of your own."; },
    shareLabel: "Address to share with viewers", copied: "Copied",
    techLabel: "Technical address, don't share it with viewers",
    techNote: function (d) { return "The platform has no address of its own yet. Give it " + d + ", so viewers get an address that is easy to remember."; },
    getOwn: function (d) { return "Get your own address: " + d; }, gettingOwn: "Connecting the address…",
    gotOwn: "Done. The address may need a minute before it answers.",
    done: "Done!", needName: "Enter your club's name.",
    elapsed: function (t) { return "Running for " + t + " · usually takes 4–6 minutes"; },
    slowNote: "This is taking longer than usual, but the installation is still running. You don't need to do anything.",
    retrying: "The first build didn't go through, so we are rebuilding automatically. It takes a few extra minutes. You don't need to do anything.",
    lostContact: "Lost contact with the page for a moment. The installation carries on at Liivo Cloud, trying to reach it again…",
    stepNote: {
      check: "Checking that the name and the address are free.",
      storage: "Starting storage for recordings and the settings. Usually takes one to two minutes.",
      token: "Giving the streaming engine access to your account.",
      config: "Saving your platform's settings.",
      app: "Creating the website and backend.",
      build: "Liivo Cloud fetches the code and builds your website. This is the longest step, usually two to four minutes.",
      online: "Starting the website and connecting your address. Almost done."
    },
    reason: {
      taken: "Choose another short name and try again.",
      source: "This account cannot install Courtside yet. Contact us at sales@eyevinn.se and we will help.",
      build: "Most likely a passing problem at Liivo Cloud. Wait a few minutes and try again with the same name. If it happens again, contact us at sales@eyevinn.se.",
      slow: "Liivo Cloud was unusually slow. Wait a few minutes and try again with the same name.",
      unreachable: "We couldn't reach Liivo Cloud. Wait a few minutes and try again with the same name.",
      signin: "Access to your account ran out. Sign out, sign in again and try once more.",
      unknown: "Try again in a while. If it happens again, contact us at sales@eyevinn.se and tell us which short name you chose.",
      lost: "We lost track of the installation, most likely because this page was restarted. Look under Your platforms to see if it is there. Otherwise, try again."
    },
    tryAgain: "Try again",
    badShortName: "The short name must be 3–21 lowercase letters or digits and start with a letter.",
    contact: {
      sending: "Sending…",
      name: "Enter your name.", email: "Enter a valid email address.", message: "Write a little more, at least ten characters.",
      rate: "You've sent several messages in a short time. Wait a while and try again.",
      failed: "The message couldn't be sent right now. Try again in a while, or email sales@eyevinn.se."
    }
  }
})[document.documentElement.lang === "en" ? "en" : "sv"];
  (function () {
    // Token model, from Liivo Cloud list prices (ceiling rates):
    // always on: app (backend + website) 10 + object storage 10 + parameter store
    // (Valkey 10 + config 1) = 31 tokens/day — see docs/cost.md.
    // live: Restreamer 160 tokens/day, metered only while running = 160/24 per hour,
    // and it stays up for 15 minutes after the last broadcast.
    var BASE_PER_DAY = 31;
    var LIVE_PER_HOUR = 160 / 24;
    var GRACE_HOURS = 0.25;
    var DAYS = 30;
    var WEEKS_PER_MONTH = 52 / 12;
    var PLANS = [
      { id: "PERSONAL", name: "Personal", price: 15, perMonth: 40 * DAYS },
      { id: "PROFESSIONAL", name: "Professional", price: 69, perMonth: 300 * DAYS },
      { id: "BUSINESS", name: "Business", price: 199, perMonth: 1000 * DAYS }
    ];
    var HEADROOM = 0.95;

    var $ = function (id) { return document.getElementById(id); };
    var fmt = function (n) { return Math.round(n).toLocaleString(T.locale); };
    var m = $("matches"), h = $("hours");

    function render() {
      var matches = +m.value, hours = +h.value;
      $("matches-out").textContent = matches;
      $("hours-out").textContent = hours.toLocaleString(T.locale) + " h";

      var base = BASE_PER_DAY * DAYS;
      var live = matches * WEEKS_PER_MONTH * (hours + GRACE_HOURS) * LIVE_PER_HOUR;
      var total = base + live;
      var plan = PLANS.find(function (p) { return total <= p.perMonth * HEADROOM; }) || PLANS[PLANS.length - 1];
      var scale = Math.max(plan.perMonth, total);

      $("tok-month").textContent = fmt(total);
      $("tok-base").textContent = fmt(base);
      $("tok-live").textContent = fmt(live);
      $("tok-plan").textContent = fmt(plan.perMonth);
      $("bar-base").style.width = (base / scale * 100) + "%";
      $("bar-live").style.width = (live / scale * 100) + "%";

      var matchesPerMonth = matches * WEEKS_PER_MONTH;
      var perMatch = plan.price / matchesPerMonth;
      $("reco-plan").innerHTML = plan.name + " <em>" + plan.price + T.perMonth + "</em>";
      $("reco-text").textContent =
        T.reco(fmt(matchesPerMonth), perMatch.toLocaleString(T.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          Math.round(total / plan.perMonth * 100));
      if (plan.id === "PROFESSIONAL" && total < PLANS[0].perMonth * 1.5)
        $("reco-text").textContent += T.recoPeak;
      if (plan.id === "BUSINESS") $("reco-text").textContent += T.recoBig;

      $("card-personal").classList.toggle("featured", plan.id === "PERSONAL");
      $("flag-personal").hidden = plan.id !== "PERSONAL";
      $("card-professional").classList.toggle("featured", plan.id === "PROFESSIONAL");
      $("flag-professional").textContent = plan.id === "PROFESSIONAL" ? T.flagFits : T.flagClub;

      document.querySelectorAll(".preset").forEach(function (b) {
        b.setAttribute("aria-pressed", String(+b.dataset.m === matches && +b.dataset.h === hours));
      });
    }

    m.addEventListener("input", render);
    h.addEventListener("input", render);
    document.querySelectorAll(".preset").forEach(function (b) {
      b.addEventListener("click", function () { m.value = b.dataset.m; h.value = b.dataset.h; render(); });
    });

    // Follow Liivo Cloud's sign-in links for each hosting plan.
    document.querySelectorAll("[data-plan]").forEach(function (b) {
      b.addEventListener("click", function () {
        var url = "https://cloud.liivo.ai/sign-in?utm_source=courtside&utm_medium=plan_" + b.dataset.plan.toLowerCase();
        window.open(url, "subscription", "width=600,height=700,toolbar=no,menubar=no,scrollbars=yes,resizable=yes");
      });
    });

    render();
  })();
  // Installer: sign in with Liivo Cloud, then create a club's Courtside in its own account.
  (function () {
    var $ = function (id) { return document.getElementById(id); };
    var STEPS = ["check", "storage", "token", "config", "app", "build", "online"];
    var signedIn = false;
    var pollTimer = null;

    function api(method, url, body) {
      return fetch(url, {
        method: method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        credentials: "same-origin"
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (r.status === 401) sessionExpired();
          if (!r.ok) throw new Error(data.error || T.error(r.status));
          return data;
        });
      });
    }

    // The sign-in can run out while the page is open (it lasts a while, and a
    // restart of this page's server ends it). Keep the panel and what was
    // typed, say so, and come back to the same form after signing in again.
    var DRAFT = "courtside-draft";
    function sessionExpired() {
      signedIn = false;
      // Only a form being filled in is worth keeping, not one already sent.
      var filling = !$("create-view").hidden && ($("f-display").value || $("f-club").value);
      try {
        if (filling) sessionStorage.setItem(DRAFT, JSON.stringify({ display: $("f-display").value, club: $("f-club").value }));
        else sessionStorage.removeItem(DRAFT);
      } catch (e) { /* no storage: the form is just empty afterwards */ }
      $("inst-expired").hidden = false;
      $("inst-expired").scrollIntoView({ block: "center" });
    }
    function restoreDraft() {
      try {
        var d = JSON.parse(sessionStorage.getItem(DRAFT) || "null");
        sessionStorage.removeItem(DRAFT);
        if (!d) return;
        $("f-display").value = d.display || "";
        $("f-club").value = d.club || "";
        suggested = slug(d.display || "");
        checkAvailable();
      } catch (e) { /* nothing saved */ }
    }

    function showPanel(on) {
      $("installera").hidden = !on;
      $("liivo-signup").hidden = on;
      document.querySelectorAll("[data-start]").forEach(function (a) {
        if (on) { a.setAttribute("href", "#installera"); a.textContent = a.id === "header-cta" ? T.yourCourtside : T.toYourCourtside; }
      });
    }

    // Suggests a short name from the club's name: "Älta IF Basket" -> "altaifbasket".
    function slug(text) {
      return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 21);
    }
    // The short name follows the club's name, unless someone has written a
    // different one: it is theirs only while it differs from the suggestion.
    var suggested = "";
    // The short name becomes the club's address, shared by every Liivo Cloud account,
    // so it is checked as it is typed rather than after a failed install.
    var availTimer, availFor = "", availOk;
    function checkAvailable() {
      var club = $("f-club").value.trim(), out = $("f-club-avail");
      clearTimeout(availTimer);
      availOk = undefined;
      out.textContent = ""; out.className = "avail";
      if (!/^[a-z][a-z0-9]{2,20}$/.test(club)) return;
      out.textContent = T.checking;
      availTimer = setTimeout(function () {
        availFor = club;
        fetch("/api/available/" + encodeURIComponent(club), { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (a) {
          if (availFor !== $("f-club").value.trim()) return;
          availOk = a.available;
          if (a.available === true) { out.textContent = T.free(a.domain); out.className = "avail ok"; }
          else if (a.available === false) { out.textContent = a.tooLong ? T.tooLong(a.tooLong) : /redan en Courtside|already have/.test(a.reason || "") ? a.reason : T.taken(a.domain); out.className = "avail bad"; }
          else out.textContent = "";
        }).catch(function () { out.textContent = ""; });
      }, 400);
    }
    $("f-display").addEventListener("input", function () {
      var club = $("f-club").value.trim(), next = slug(this.value);
      if (!club || club === suggested) $("f-club").value = next;
      suggested = next;
      checkAvailable();
    });
    $("f-club").addEventListener("input", function () { this.value = this.value.toLowerCase(); checkAvailable(); });
    function clearForm() {
      $("f-display").value = ""; $("f-club").value = ""; suggested = "";
      checkAvailable();
    }

    function el(tag, attrs, text) {
      var e = document.createElement(tag);
      for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
      if (text) e.textContent = text;
      return e;
    }

    function loadAccount() {
      api("GET", "/api/account").then(function (a) {
        $("acc-plan").textContent = a.plan ? T.plan + a.plan.charAt(0) + a.plan.slice(1).toLowerCase() : "";
        $("acc-tokens").textContent = a.tokensLeft != null ? Math.round(a.tokensLeft).toLocaleString(T.locale) + T.tokensLeft : "";
        $("inst-sportalong").hidden = !a.sportalong;
        $("inst-sportalong").textContent = T.sportalong;
      }).catch(function () {});
    }

    var STATUS = T.status;
    var CHANGELOG = "https://github.com/borisasadanin/courtside/blob/master/CHANGELOG.md";

    function loadList() {
      return api("GET", "/api/installations").then(function (d) {
        var list = $("inst-list");
        list.textContent = "";
        $("inst-empty").hidden = d.installations.length > 0;
        d.installations.forEach(function (i) {
          var li = el("li", { "class": "inst-item" });
          var row = el("div", { "class": "row" });
          row.appendChild(el("span", { "class": "name" }, i.club));
          var st = STATUS[i.status] || [i.status || T.unknown, ""];
          row.appendChild(el("span", { "class": "status " + st[1] }, st[0]));
          li.appendChild(row);
          if (i.status !== "installing") li.appendChild(el("span", { "class": "inst-version" }, T.version(i.version)));
          if (i.url && i.own) {
            li.appendChild(el("span", { "class": "url-label" }, T.shareLabel));
            li.appendChild(el("a", { "class": "url", href: i.url, target: "_blank", rel: "noopener" }, i.url.replace(/^https:\/\//, "")));
          } else if (i.url) {
            // Only the club's own address is worth handing out. Without one,
            // the numbered address still works but is offered as a fix, not a link to share.
            li.appendChild(el("span", { "class": "url-label" }, T.techLabel));
            li.appendChild(el("a", { "class": "url url-tech", href: i.url, target: "_blank", rel: "noopener" }, i.url.replace(/^https:\/\//, "")));
            if (i.address && i.status !== "installing") {
              li.appendChild(el("p", { "class": "url-note" }, T.techNote(i.address)));
              var own = el("button", { type: "button", "class": "btn btn-primary btn-sm" }, T.getOwn(i.address));
              own.addEventListener("click", function () {
                own.disabled = true; own.textContent = T.gettingOwn;
                api("POST", "/api/installations/" + i.club + "/address").then(function () {
                  alert(T.gotOwn);
                  loadList();
                }).catch(function (e) { alert(e.message); own.disabled = false; own.textContent = T.getOwn(i.address); });
              });
              li.appendChild(own);
            }
          }
          if (i.upgradeTo && i.status === "running") {
            var up = el("div", { "class": "inst-upgrade" });
            up.appendChild(el("span", null, T.upgradeNote(i.upgradeTo)));
            up.appendChild(el("a", { href: CHANGELOG, target: "_blank", rel: "noopener" }, T.whatsNew));
            var upBtn = el("button", { type: "button", "class": "btn btn-primary btn-sm" }, T.upgrade(i.upgradeTo));
            upBtn.addEventListener("click", function () {
              if (!confirm(T.upgradeConfirm(i.upgradeTo) + (i.sportalong ? "\n\n" + T.sportalong : ""))) return;
              upBtn.disabled = true; upBtn.textContent = T.upgrading;
              api("POST", "/api/installations/" + i.club + "/upgrade").then(function (d) {
                alert(T.upgradeStarted(d.version));
                loadList();
              }).catch(function (e) { alert(e.message); upBtn.disabled = false; upBtn.textContent = T.upgrade(i.upgradeTo); });
            });
            up.appendChild(upBtn);
            li.appendChild(up);
          }
          if (i.status !== "installing") {
            var actions = el("div", { "class": "inst-actions" });
            var renew = el("button", { type: "button", "class": "btn btn-secondary btn-sm" }, T.renew);
            renew.title = T.renewTitle;
            renew.addEventListener("click", function () {
              renew.disabled = true; renew.textContent = T.renewing;
              api("POST", "/api/installations/" + i.club + "/renew").then(function () {
                renew.textContent = T.renewed;
              }).catch(function (e) { alert(e.message); renew.disabled = false; renew.textContent = T.renew; });
            });
            var reset = el("button", { type: "button", "class": "btn btn-secondary btn-sm" }, T.reset);
            reset.title = T.resetTitle;
            reset.addEventListener("click", function () {
              if (!confirm(T.resetConfirm)) return;
              reset.disabled = true; reset.textContent = T.resetting;
              api("POST", "/api/installations/" + i.club + "/reset-admin").then(function (d) {
                reset.textContent = T.resetDone;
                var note = el("p", { "class": "inst-reset" }, T.resetNote(d.setupCode));
                if (i.url) {
                  note.appendChild(document.createTextNode(" "));
                  note.appendChild(el("a", { href: i.url + "/#setup=" + encodeURIComponent(d.setupCode), target: "_blank", rel: "noopener" }, T.open));
                }
                li.appendChild(note);
              }).catch(function (e) { alert(e.message); reset.disabled = false; reset.textContent = T.reset; });
            });
            var fix = el("button", { type: "button", "class": "btn btn-secondary btn-sm" }, T.repair);
            fix.title = T.repairTitle;
            fix.addEventListener("click", function () {
              if (!confirm(T.repairConfirm + (i.sportalong ? "\n\n" + T.repairSportalong + "\n\n" + T.sportalong : ""))) return;
              fix.disabled = true; fix.textContent = T.repairing;
              api("POST", "/api/installations/" + i.club + "/repair").then(function (d) {
                fix.textContent = T.repairDone;
                var note = el("p", { "class": "inst-reset" }, T.repairNote(d.setupCode));
                if (i.url) {
                  note.appendChild(document.createTextNode(" "));
                  note.appendChild(el("a", { href: i.url + "/#setup=" + encodeURIComponent(d.setupCode), target: "_blank", rel: "noopener" }, T.open));
                }
                li.appendChild(note);
              }).catch(function (e) { alert(e.message); fix.disabled = false; fix.textContent = T.repair; });
            });
            var del = el("button", { type: "button", "class": "btn btn-secondary btn-sm" }, T.remove);
            del.addEventListener("click", function () {
              var answer = prompt(T.removeConfirm(i.club));
              if (answer === null) return;
              del.disabled = true; del.textContent = T.removing;
              api("DELETE", "/api/installations/" + i.club, { confirm: answer.trim() }).then(loadList)
                .catch(function (e) { alert(e.message); del.disabled = false; del.textContent = T.remove; });
            });
            actions.appendChild(renew);
            actions.appendChild(reset);
            actions.appendChild(fix);
            actions.appendChild(del);
            li.appendChild(actions);
          }
          list.appendChild(li);
        });
      }).catch(function (e) { $("inst-empty").hidden = false; $("inst-empty").textContent = e.message; });
    }

    // How long it has run, from the server's own count, ticking between polls.
    var elapsedAt = 0, elapsedBase = 0, tickTimer = null;
    function clock(ms) {
      var sec = Math.floor(ms / 1000);
      return Math.floor(sec / 60) + ":" + ("0" + (sec % 60)).slice(-2);
    }
    function tick() {
      $("progress-meta").textContent = T.elapsed(clock(elapsedBase + Date.now() - elapsedAt));
    }

    function showProgress(job) {
      $("create-view").hidden = true;
      $("progress-view").hidden = false;
      $("progress-club").textContent = job.club;
      var at = STEPS.indexOf(job.step);
      document.querySelectorAll("#steps li").forEach(function (li) {
        var i = STEPS.indexOf(li.dataset.step);
        li.className = i < at || job.state === "done" ? "done" : i === at ? (job.state === "failed" ? "fail" : "now") : "";
      });
      var running = job.state === "running";
      elapsedBase = job.elapsed || 0;
      elapsedAt = Date.now();
      clearInterval(tickTimer);
      if (running) { tick(); tickTimer = setInterval(tick, 1000); } else { $("progress-meta").textContent = ""; }
      var note = "";
      if (running) {
        note = job.retrying ? T.retrying : elapsedBase > 9 * 60000 ? T.slowNote : (T.stepNote[job.step] || "");
      }
      $("progress-now").textContent = note;
      $("progress-now").className = "progress-now" + (job.retrying || elapsedBase > 9 * 60000 ? " progress-warn" : "");
      $("progress-calm").hidden = !running;
      var failed = job.state === "failed";
      $("progress-fail").hidden = !failed;
      if (failed) {
        // The server's own wording is Swedish; the English page relies on the advice.
        $("progress-error").textContent = T.locale === "sv-SE" ? (job.error || "") : "";
        $("progress-error").hidden = !$("progress-error").textContent;
        $("progress-advice").textContent = T.reason[job.reason] || T.reason.unknown;
      }
      $("progress-back").hidden = running;
      $("progress-back").textContent = failed ? T.tryAgain : backLabel;
      $("progress-back").dataset.reason = failed ? job.reason || "" : "";
      if (job.state === "done") {
        $("progress-h").textContent = T.done;
        $("done-box").hidden = false;
        $("done-code").textContent = job.setupCode;
        $("done-url").textContent = job.siteUrl.replace(/^https:\/\//, "");
        $("done-url").href = job.siteUrl;
        $("done-noown").hidden = job.own !== false;
        $("done-open").href = job.siteUrl + "/#setup=" + encodeURIComponent(job.setupCode);
        $("done-copy").onclick = function () {
          var b = this;
          navigator.clipboard.writeText(job.siteUrl).then(function () { b.textContent = T.copied; });
        };
      }
      if (!running) { clearTimeout(pollTimer); pollTimer = null; loadList(); loadAccount(); }
    }

    // Asks every three seconds. When the page cannot reach its server, it
    // waits longer each time, up to half a minute, and says so instead of
    // giving up: the installation itself runs on regardless.
    function poll(club) {
      clearTimeout(pollTimer);
      var delay = 3000, misses = 0;
      function next() { pollTimer = setTimeout(once, delay); }
      function once() {
        fetch("/api/installations/" + club + "/job", { credentials: "same-origin" }).then(function (r) {
          if (r.status === 401) { sessionExpired(); return; }
          if (r.status === 404) {
            showProgress({ club: club, step: "build", state: "failed", reason: "lost", error: "" });
            return;
          }
          if (!r.ok) throw new Error(String(r.status));
          return r.json().then(function (job) {
            misses = 0; delay = 3000;
            showProgress(job);
            if (job.state === "running") next();
          });
        }).catch(function () {
          misses += 1;
          delay = Math.min(30000, delay * 2);
          if (misses >= 2) {
            $("progress-now").textContent = T.lostContact;
            $("progress-now").className = "progress-now progress-warn";
          }
          next();
        });
      }
      next();
    }

    var backLabel = $("progress-back").textContent;
    var headHTML = $("progress-h").innerHTML;
    $("progress-back").addEventListener("click", function () {
      var reason = this.dataset.reason;
      // After a platform is made, the form starts over; after a failure it
      // keeps what was typed, to try again.
      if (!$("done-box").hidden) clearForm();
      clearInterval(tickTimer);
      $("progress-view").hidden = true;
      $("done-box").hidden = true;
      $("progress-fail").hidden = true;
      $("progress-h").innerHTML = headHTML;
      $("create-view").hidden = false;
      // The form still holds what was typed; a taken name is the thing to change.
      if (reason === "taken") { $("f-club").focus(); $("f-club").select(); }
      if (reason === "signin") $("signout").focus();
    });

    $("create-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var displayName = $("f-display").value.trim();
      var club = $("f-club").value.trim();
      $("create-error").textContent = "";
      if (!displayName) { $("create-error").textContent = T.needName; $("f-display").focus(); return; }
      if (!/^[a-z][a-z0-9]{2,20}$/.test(club)) {
        $("f-club").setAttribute("aria-invalid", "true");
        $("create-error").textContent = T.badShortName;
        $("f-club").focus();
        return;
      }
      if (availOk === false) { $("create-error").textContent = $("f-club-avail").textContent; $("f-club").focus(); return; }
      $("f-club").removeAttribute("aria-invalid");
      $("create-btn").disabled = true;
      api("POST", "/api/installations", { club: club, displayName: displayName }).then(function (job) {
        showProgress(job);
        poll(club);
        loadList();
      }).catch(function (e) {
        if (signedIn) $("create-error").textContent = e.message;
      }).then(function () { $("create-btn").disabled = false; });
    });

    $("signout").addEventListener("click", function () {
      fetch("/auth/signout", { method: "POST", credentials: "same-origin" }).then(function () { location.href = location.pathname + "?auth=signedout#kom-igang"; });
    });

    document.addEventListener("visibilitychange", function () {
      if (document.hidden || !signedIn) return;
      fetch("/auth/status", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (st) {
        if (!st.authenticated) sessionExpired();
      }).catch(function () {});
    });

    var authReason = new URLSearchParams(location.search).get("auth");
    if (authReason && T.auth[authReason]) {
      $("auth-notice").textContent = T.auth[authReason];
      $("auth-notice").hidden = false;
      history.replaceState(null, "", location.pathname + location.hash);
    }

    fetch("/auth/status", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (s) {
      signedIn = !!s.authenticated;
      showPanel(signedIn);
      if (!signedIn) return;
      loadAccount();
      loadList();
      restoreDraft();
      var params = new URLSearchParams(location.search);
      if (params.get("start") === "1") {
        history.replaceState(null, "", location.pathname);
        $("installera").scrollIntoView();
        $("f-display").focus();
      }
    }).catch(function () {});
  })();

// The contact form: posts to /api/contact and shows a thank-you in its place.
(function () {
  var form = document.getElementById("contact-form");
  if (!form) return;
  var shown = Date.now();
  var error = document.getElementById("contact-error");
  var send = document.getElementById("contact-send");
  var label = send.textContent;
  var fields = { name: "c-name", email: "c-email", message: "c-message" };

  function fail(problem) {
    error.textContent = T.contact[problem] || T.contact.failed;
    Object.keys(fields).forEach(function (k) { document.getElementById(fields[k]).removeAttribute("aria-invalid"); });
    if (fields[problem]) {
      var el = document.getElementById(fields[problem]);
      el.setAttribute("aria-invalid", "true");
      el.focus();
    }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var v = function (id) { return document.getElementById(id).value; };
    var data = {
      name: v("c-name"), email: v("c-email"), club: v("c-club"), message: v("c-message"),
      website: v("c-website"), t: shown, lang: document.documentElement.lang === "en" ? "en" : "sv"
    };
    error.textContent = "";
    send.disabled = true;
    send.textContent = T.contact.sending;
    fetch("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (r) {
        if (r.ok) {
          form.hidden = true;
          var done = document.getElementById("contact-done");
          done.hidden = false;
          done.focus();
        } else fail(r.error);
      })
      .catch(function () { fail("failed"); })
      .then(function () { send.disabled = false; send.textContent = label; });
  });
})();

// Linking straight to a folded section should also reveal its contents.
(function () {
  function reveal(hash) {
    var target = document.getElementById(hash.slice(1));
    if (!target) return;
    for (var el = target; el; el = el.parentElement) {
      if (el.tagName === "DETAILS") el.open = true;
    }
  }
  document.addEventListener("click", function (event) {
    var link = event.target.closest('a[href^="#"]');
    if (link) reveal(link.hash);
  });
  window.addEventListener("hashchange", function () { reveal(location.hash); });
  reveal(location.hash);
})();
