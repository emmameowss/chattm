if (navigator.userAgent.includes("chattm-desktop/")) {
  const root = document.documentElement;
  const syncFocus = () => root.classList.toggle("desktop-inactive", !document.hasFocus());
  root.classList.add("desktop");
  window.addEventListener("focus", syncFocus);
  window.addEventListener("blur", syncFocus);
  document.addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.id = "desktop-titlebar";
    const syncTitle = () => { bar.textContent = root.dataset.desktopTitle || "chat™"; };
    syncTitle();
    document.body.prepend(bar);
    syncFocus();
    new MutationObserver(syncTitle).observe(root, { attributes: true, attributeFilter: ["data-desktop-title"] });
  });
}
