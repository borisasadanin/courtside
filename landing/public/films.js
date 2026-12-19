// The UI animations, viewer counter and progress bar share one scene clock.
(function () {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const labels = document.documentElement.lang === "en"
    ? { pause: "Pause film", play: "Play film" }
    : { pause: "Pausa filmen", play: "Spela filmen" };

  document.querySelectorAll(".film").forEach(function (film) {
    const scenes = film.querySelectorAll(".scene");
    const caption = film.querySelector(".film-caption span");
    const bar = film.querySelector(".film-bar");
    const toggle = film.querySelector(".film-toggle");
    let index = 0, elapsed = 0, lastTime, frame;
    let visible = false, userPaused = false;

    function show(i) {
      scenes[index].classList.remove("on");
      index = i;
      elapsed = 0;
      scenes[i].classList.add("on");
      caption.textContent = scenes[i].dataset.caption;
    }

    function tick(now) {
      elapsed += now - lastTime;
      lastTime = now;
      const scene = scenes[index];
      const progress = Math.min(1, elapsed / Number(scene.dataset.dur));
      bar.style.transform = "scaleX(" + (index + progress) / scenes.length + ")";
      const counter = scene.querySelector("[data-count]");
      if (counter) {
        const k = Math.min(1, elapsed / 2400);
        const viewers = Math.round(counter.dataset.count * (1 - (1 - k) ** 3));
        counter.textContent = counter.textContent.replace(/^\d+/, viewers);
      }
      if (progress === 1) show((index + 1) % scenes.length);
      frame = requestAnimationFrame(tick);
    }

    if (reduced) {
      show(scenes.length - 1);
      toggle.hidden = true;
      return;
    }

    function updatePlayback() {
      const playing = visible && !userPaused;
      film.classList.toggle("paused", !playing);
      toggle.textContent = playing ? "❚❚" : "▶";
      toggle.setAttribute("aria-label", playing ? labels.pause : labels.play);
      cancelAnimationFrame(frame);
      if (playing) {
        lastTime = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }

    show(0);
    updatePlayback();
    toggle.addEventListener("click", function () {
      userPaused = !userPaused;
      updatePlayback();
    });
    new IntersectionObserver(function ([entry]) {
      visible = entry.isIntersecting;
      updatePlayback();
    }).observe(film);
  });
})();
