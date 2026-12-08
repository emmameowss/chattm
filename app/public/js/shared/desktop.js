const desktopVersion = navigator.userAgent.match(/chattm-desktop\/([\w.-]+)/)?.[1];

if (desktopVersion) {
  window.DESKTOP_VERSION = desktopVersion;
  const root = document.documentElement;
  const syncFocus = () => root.classList.toggle("desktop-inactive", !document.hasFocus());
  root.classList.add("desktop", navigator.userAgent.includes("Mac OS X") ? "desktop-mac" : "desktop-overlay");
  window.addEventListener("focus", syncFocus);
  window.addEventListener("blur", syncFocus);
  document.addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.id = "desktop-titlebar";
    const syncTitle = () => {
      const unread = Number(root.dataset.desktopUnread) || 0;
      const status = root.dataset.desktopStatus;
      bar.textContent = `${unread ? `(${unread}) ` : ""}${root.dataset.desktopTitle || "chat™"}${status ? ` · ${status}` : ""}`;
    };
    syncTitle();
    document.body.prepend(bar);
    syncFocus();
    new MutationObserver(syncTitle).observe(root, { attributes: true, attributeFilter: ["data-desktop-title", "data-desktop-unread", "data-desktop-status"] });
  });
}
