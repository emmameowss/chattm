async function loadSiteAnnouncement() {
  try {
    const response = await fetch("/announcement", { cache: "no-store" });
    if (!response.ok) return;
    const announcement = await response.json();
    if (!announcement.enabled || !announcement.message ||
        (announcement.hideable && localStorage.getItem(`announcement-dismissed:${announcement.id}`) === "1")) return;

    const banner = document.createElement("div");
    banner.id = "site-announcement";
    banner.className = `site-announcement type-${announcement.type} color-${announcement.color}`;
    banner.setAttribute("role", announcement.type === "urgent" ? "alert" : "status");
    const iconNames = { info: "info-circle", success: "circle-check", warning: "alert-triangle", urgent: "alert-circle" };
    const icon = document.createElement("i");
    icon.className = `ti ti-${iconNames[announcement.type] || iconNames.info}`;
    icon.setAttribute("aria-hidden", "true");
    const message = document.createElement("span");
    message.textContent = announcement.message;
    banner.append(icon, message);
    if (announcement.hideable) {
      const close = document.createElement("button");
      close.type = "button";
      close.className = "site-announcement-close";
      close.setAttribute("aria-label", "dismiss announcement");
      close.innerHTML = '<i class="ti ti-x" aria-hidden="true"></i>';
      close.addEventListener("click", () => {
        localStorage.setItem(`announcement-dismissed:${announcement.id}`, "1");
        banner.remove();
        document.documentElement.style.removeProperty("--announcement-height");
        document.body.classList.remove("has-announcement");
      });
      banner.append(close);
    }
    document.body.prepend(banner);
    document.body.classList.add("has-announcement");
    const applyHeight = () => document.documentElement.style.setProperty("--announcement-height", `${banner.getBoundingClientRect().height}px`);
    requestAnimationFrame(applyHeight);
    new ResizeObserver(applyHeight).observe(banner);
  } catch (error) {
    console.warn("could not load site announcement", error);
  }
}

loadSiteAnnouncement();
