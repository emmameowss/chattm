export const phone = window.matchMedia("(max-width: 600px)");

const root = document.documentElement;
const overlays = [];
const openSheets = new Set();
let skipPops = 0;
let pendingPushes = 0;

export function pushOverlay(close) {
  overlays.push(close);
  if (skipPops) pendingPushes++;
  else history.pushState({ overlay: overlays.length }, "");
}

export function popOverlay(close) {
  const index = overlays.lastIndexOf(close);
  if (index === -1) return;
  overlays.splice(index, 1);
  if (pendingPushes) {
    pendingPushes--;
    return;
  }
  skipPops++;
  history.back();
}

window.addEventListener("popstate", () => {
  if (skipPops) {
    skipPops--;
    if (!skipPops) for (; pendingPushes > 0; pendingPushes--) history.pushState({ overlay: overlays.length }, "");
    return;
  }
  overlays.pop()?.();
});

export function closeTopOverlay() {
  const close = overlays[overlays.length - 1];
  if (!close) return;
  close();
  popOverlay(close);
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !overlays.length || document.querySelector("dialog[open]")) return;
  e.stopImmediatePropagation();
  closeTopOverlay();
}, true);

function drawerButtons() {
  return document.querySelectorAll(".drawer-open-btn");
}

function setExpanded() {
  const left = root.classList.contains("drawer-left-open");
  drawerButtons().forEach((button) => button.setAttribute("aria-expanded", String(left)));
}

function hideDrawers() {
  root.classList.remove("drawer-left-open", "drawer-right-open");
  setExpanded();
}

function drawerOpen() {
  return root.classList.contains("drawer-left-open") || root.classList.contains("drawer-right-open");
}

export function openDrawer(side) {
  if (!phone.matches) return;
  const wasOpen = drawerOpen();
  root.classList.remove("drawer-left-open", "drawer-right-open");
  root.classList.add(side === "right" ? "drawer-right-open" : "drawer-left-open");
  setExpanded();
  if (!wasOpen) pushOverlay(hideDrawers);
}

export function closeDrawers() {
  if (!drawerOpen()) return;
  hideDrawers();
  popOverlay(hideDrawers);
}

export function setDrawerUnread(hasUnread) {
  document.querySelectorAll(".drawer-unread").forEach((dot) => {
    dot.hidden = !hasUnread;
  });
}

function bindSwipes() {
  const edge = 24;
  const commit = 40;
  let start = null;

  document.addEventListener("touchstart", (e) => {
    start = null;
    if (!phone.matches || e.touches.length !== 1) return;
    if (overlays.length && !drawerOpen()) return;
    if (document.querySelector("#settings-panel")?.style.display === "block") return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (drawerOpen()) start = { x, y, mode: "close" };
    else if (x <= edge) start = { x, y, mode: "left" };
    else if (x >= window.innerWidth - edge) start = { x, y, mode: "right" };
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!start) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx)) {
      start = null;
      return;
    }
    if (Math.abs(dx) < commit || Math.abs(dx) < 2 * Math.abs(dy)) return;
    const mode = start.mode;
    start = null;
    if (mode === "left" && dx > 0) openDrawer("left");
    else if (mode === "right" && dx < 0) openDrawer("right");
    else if (mode === "close") {
      const left = root.classList.contains("drawer-left-open");
      if ((left && dx < 0) || (!left && dx > 0)) closeDrawers();
    }
  }, { passive: true });

  document.addEventListener("touchend", () => {
    start = null;
  }, { passive: true });
}

export function initMobileShell() {
  drawerButtons().forEach((button) => button.addEventListener("click", () => openDrawer("left")));
  document.querySelector("#drawer-backdrop").addEventListener("click", () => closeTopOverlay());
  phone.addEventListener("change", () => {
    if (!phone.matches) closeDrawers();
  });
  bindSwipes();
}

export function onLongPress(element, handler) {
  const delay = 450;
  const slop = 10;
  let timer = null;
  let origin = null;
  let swallow = null;

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  const release = () => {
    cancel();
    if (!swallow) return;
    const pending = swallow;
    swallow = null;
    setTimeout(() => window.removeEventListener("click", pending, { capture: true }), 100);
  };

  element.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return cancel();
    origin = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    cancel();
    timer = setTimeout(() => {
      timer = null;
      navigator.vibrate?.(10);
      swallow = (event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      handler(e);
    }, delay);
  }, { passive: true });

  element.addEventListener("touchmove", (e) => {
    if (!timer) return;
    const dx = e.touches[0].clientX - origin.x;
    const dy = e.touches[0].clientY - origin.y;
    if (Math.hypot(dx, dy) >= slop) cancel();
  }, { passive: true });

  element.addEventListener("touchend", release, { passive: true });
  element.addEventListener("touchcancel", release, { passive: true });
}

export function trackSheet(element, isOpen, close, { backdrop = true, onClose } = {}) {
  let active = false;
  new MutationObserver(() => {
    const open = isOpen();
    if (open && !active && phone.matches) {
      active = true;
      if (backdrop) {
        openSheets.add(element);
        root.classList.add("sheet-open");
      }
      pushOverlay(close);
    } else if (!open && active) {
      active = false;
      openSheets.delete(element);
      if (!openSheets.size) root.classList.remove("sheet-open");
      onClose?.();
      popOverlay(close);
    }
  }).observe(element, { attributes: true, attributeFilter: ["hidden", "style", "class", "open"] });
}
