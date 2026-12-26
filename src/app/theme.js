// The color theme picked in the header's menu: 자동 (the system's, the default), 라이트 or 다크. A classic script
// loaded in <head> of every page, so the choice is on <html> (data-theme) before anything is drawn and a dark page
// never flashes white. The choice stays in this browser (localStorage); where storage is refused, a choice holds on
// the page it was made on and every other page follows the system.
(() => {
  const root = document.documentElement;
  const key = "theme";

  /** @param {string | null | undefined} choice */
  const apply = (choice) => {
    if (choice === "light" || choice === "dark") {
      root.dataset.theme = choice;
    } else {
      delete root.dataset.theme;
    }
  };
  /** The stored choice: null for none, undefined where storage is refused. */
  const stored = () => {
    try {
      return localStorage.getItem(key);
    } catch {
      return undefined;
    }
  };
  /** The menu shows what the page shows. */
  const show = () => {
    const select = document.getElementById("theme-select");
    if (select instanceof HTMLSelectElement) {
      select.value = root.dataset.theme ?? "system";
    }
  };
  // Where storage is refused, a choice made on this page is all there is, so it is left alone.
  const refresh = () => {
    const choice = stored();
    if (choice !== undefined) {
      apply(choice);
    }
    show();
  };

  apply(stored());

  // Listening on the document, the menu works as soon as it is parsed, before the page's other scripts have run.
  document.addEventListener("change", (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.id !== "theme-select") {
      return;
    }
    apply(select.value);
    try {
      if (select.value === "system") {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, select.value);
      }
    } catch {
      // Not kept: the choice holds on this page only.
    }
  });
  // This runs in <head>, before the menu exists; the document's state first changes once the page is parsed.
  document.addEventListener("readystatechange", show, { once: true });
  // Picked in another tab; or picked on another page before going back to this one, which the browser may show from
  // its back/forward cache or reload with the menu's old value.
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) {
      refresh();
    }
  });
  window.addEventListener("pageshow", refresh);
})();
