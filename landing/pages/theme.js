// Inlined before stylesheets so the first paint uses the visitor's preference.
(() => {
  const key = "courtside.theme";
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  const system = matchMedia("(prefers-color-scheme: dark)");
  let choice;
  try { choice = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }

  function apply() {
    const dark = choice === "dark" || (choice !== "light" && system.matches);
    root.dataset.theme = dark ? "dark" : "light";
    color.content = dark ? "#0c1422" : "#fffdf7";
  }
  apply();
  system.addEventListener("change", apply);

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("theme-switch");
    button.hidden = false;
    button.addEventListener("click", () => {
      choice = root.dataset.theme === "dark" ? "light" : "dark";
      apply();
      try { localStorage.setItem(key, choice); } catch { /* Keep this page's choice. */ }
    });
  });
})();
