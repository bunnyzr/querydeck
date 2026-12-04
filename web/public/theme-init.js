(function () {
  try {
    var stored = localStorage.getItem("querydeck.theme");
    var prefersDark =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    var theme =
      stored === "light" || stored === "dark" ? stored : prefersDark ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "light" ? "#f7f8fa" : "#0f1115");
  } catch (_error) {
    document.documentElement.dataset.theme = "light";
  }
})();
