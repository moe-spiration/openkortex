/* Documentation pages: the filter above the page list and the page list as a menu on small screens. No storage, no requests. */
(() => {
  const input = document.querySelector("[data-doc-filter]");
  if (input) {
    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      for (const sec of document.querySelectorAll(".dn-sec")) {
        let shown = 0;
        for (const a of sec.querySelectorAll("a[data-keys]")) {
          const hit = !q || a.dataset.keys.includes(q);
          a.parentElement.hidden = !hit;
          if (hit) shown++;
        }
        sec.hidden = shown === 0;
      }
    });
  }
  const menu = document.querySelector("[data-doc-menu]");
  const nav = document.querySelector("[data-doc-nav]");
  if (menu && nav) {
    menu.addEventListener("click", () => {
      const open = menu.getAttribute("aria-expanded") !== "true";
      menu.setAttribute("aria-expanded", String(open));
      nav.classList.toggle("is-open", open);
    });
  }
})();
