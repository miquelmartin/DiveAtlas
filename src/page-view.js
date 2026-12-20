(() => {
  if (location.origin !== "https://dive.miquelmartin.org" ||
      !["/", "/index.html"].includes(location.pathname) || window !== window.top) return;

  function checkExclusion() {
    let excluded;
    try {
      excluded = localStorage.getItem("skipgc") === "t";
      if (location.hash !== "#toggle-goatcounter") return excluded;
      if (excluded) localStorage.removeItem("skipgc");
      else localStorage.setItem("skipgc", "t");
    } catch {
      console.warn("Skipping GoatCounter: the browser's self-exclusion preference is unavailable.");
      return true;
    }
    // Reloading after opting out must not toggle the preference back on.
    history.replaceState(history.state, "", location.pathname + location.search);
    window.alert(`GoatCounter page views are now ${excluded ? "enabled" : "disabled"} in this browser.`);
    return true;
  }

  window.addEventListener("load", () => {
    window.addEventListener("hashchange", () => {
      if (location.hash === "#toggle-goatcounter") checkExclusion();
    });
    if (checkExclusion() || !navigator.onLine || !crypto.randomUUID) return;

    const url = new URL("https://miquelmartin.goatcounter.com/count");
    url.search = new URLSearchParams({ p: "/diveatlas", t: "DiveAtlas", rnd: crypto.randomUUID() });
    if (navigator.webdriver) url.searchParams.set("b", "153");
    const pixel = new Image();
    pixel.referrerPolicy = "no-referrer";
    pixel.crossOrigin = "anonymous";
    pixel.src = url.href;
  }, { once: true });
})();
