const LIGHT_THRESHOLD = 0.18;

function nameHash(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++)
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return hash;
}

function findPreset(value, presets) {
  return (presets || []).find((p) => p.value === value) || null;
}

function parseHex(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function channelLuminance(v) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  return 0.2126 * channelLuminance(rgb[0]) + 0.7152 * channelLuminance(rgb[1]) + 0.0722 * channelLuminance(rgb[2]);
}

function themeStops(theme, presets) {
  if (!theme) return [];
  if (theme.preset) {
    const preset = findPreset(theme.preset, presets);
    return preset ? preset.gradient.match(/#[0-9a-f]{3,6}\b/gi) || [] : [];
  }
  return [theme.top, theme.bottom].filter(Boolean);
}

export function themeBackground(theme, presets) {
  if (!theme) return null;
  if (theme.preset) {
    const preset = findPreset(theme.preset, presets);
    return preset ? preset.gradient.replace("90deg", "180deg") : null;
  }
  if (theme.top && theme.bottom) return `linear-gradient(180deg, ${theme.top}, ${theme.bottom})`;
  return null;
}

export function themeIsLight(theme, presets) {
  const values = themeStops(theme, presets).map(luminance).filter((v) => v !== null);
  if (!values.length) return false;
  return values.reduce((a, b) => a + b, 0) / values.length > LIGHT_THRESHOLD;
}

export function themeLuminanceAt(theme, presets, fraction) {
  const values = themeStops(theme, presets).map(luminance).filter((v) => v !== null);
  if (!values.length) return null;
  if (values.length === 1) return values[0];
  const position = Math.min(1, Math.max(0, fraction)) * (values.length - 1);
  const index = Math.min(values.length - 2, Math.floor(position));
  const t = position - index;
  return values[index] + (values[index + 1] - values[index]) * t;
}

export function cssLuminance(value) {
  const values = [];
  for (const match of String(value ?? "").matchAll(/rgba?\(([^)]+)\)/g)) {
    const [r, g, b, a = "1"] = match[1].split(/[\s,\/]+/).filter(Boolean);
    if (parseFloat(a) === 0) continue;
    values.push(0.2126 * channelLuminance(+r) + 0.7152 * channelLuminance(+g) + 0.0722 * channelLuminance(+b));
  }
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function plateTone({ backgroundLum, nameLum }) {
  if (nameLum != null && nameLum > 0.4) return "dark";
  if (nameLum != null && nameLum < 0.12) return "light";
  if (nameLum != null) return backgroundLum != null && backgroundLum < 0.06 ? "dark" : "light";
  if (backgroundLum == null) return null;
  return backgroundLum > LIGHT_THRESHOLD ? "light" : "dark";
}

const PLATE_SELECTOR = ".profile-identity, .profile-status, .profile-bio, .profile-actions, .profile-view-full, .profile-about, .profile-details";

function nameLuminance(nameEl) {
  if (!nameEl) return null;
  const style = getComputedStyle(nameEl);
  const clipped = (style.webkitBackgroundClip || style.backgroundClip) === "text";
  return clipped ? cssLuminance(style.backgroundImage) : cssLuminance(style.color);
}

function applyPlateTones(root, theme, presets) {
  const plates = root.querySelectorAll(PLATE_SELECTOR);
  for (const plate of plates) plate.classList.remove("plate-light", "plate-dark");
  if (!root.classList.contains("has-theme") || !root.isConnected) return;
  const rootBox = root.getBoundingClientRect();
  const offset = parseFloat(getComputedStyle(root).backgroundPositionY) || 0;
  const height = Math.max(1, rootBox.height - offset);
  for (const plate of plates) {
    if (plate.hidden) continue;
    const box = plate.getBoundingClientRect();
    const fraction = (box.top + box.height / 2 - rootBox.top - offset) / height;
    const backgroundLum = themeLuminanceAt(theme, presets, fraction);
    const isIdentity = plate.classList.contains("profile-identity");
    const tone = plateTone({
      backgroundLum,
      nameLum: isIdentity ? nameLuminance(plate.querySelector(".profile-name")) : null,
    });
    if (tone) plate.classList.add(`plate-${tone}`);
    if (isIdentity && backgroundLum != null) {
      plate.style.setProperty("--plate-shade", String(Math.min(0.5, 0.18 + backgroundLum * 0.45).toFixed(2)));
    }
  }
}

export function bannerFallback(nameColor, username, presets) {
  if (nameColor) {
    const preset = findPreset(nameColor, presets);
    if (preset) return preset.gradient.replace("90deg", "180deg");
    const rgb = /^#/.test(nameColor) ? parseHex(nameColor) : null;
    if (rgb) return `rgb(${rgb.map((v) => Math.round(v * 0.45)).join(", ")})`;
  }
  return `hsl(${nameHash(username || "") % 360}, 45%, 30%)`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const btn = el("button", className, text);
  btn.type = "button";
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick(event);
  });
  return btn;
}

function relativeTime(ms) {
  const diff = Date.now() - ms;
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 2592000000) return `${Math.floor(diff / 86400000)}d ago`;
  return new Date(ms).toLocaleDateString();
}

function presenceOf(data, isSelf) {
  if (isSelf) return data.status || "online";
  if (!data.online) return "offline";
  return data.status || "online";
}

function buildBanner(data, presets, forceFallback) {
  const banner = el("div", "profile-banner");
  if (!forceFallback && data.banner && data.banner.url) {
    banner.classList.add("has-image");
    banner.style.backgroundImage = `url("${String(data.banner.url).replace(/["\\\n\r]/g, "")}")`;
    banner.style.backgroundSize = "cover";
    banner.style.backgroundPosition = `${Number(data.banner.focusX ?? 50)}% ${Number(data.banner.focusY ?? 50)}%`;
    banner.style.backgroundRepeat = "no-repeat";
  } else {
    banner.style.background = bannerFallback(data.color, data.username, presets);
  }
  return banner;
}

function buildAvatar(data, presence) {
  const wrap = el("div", "profile-avatar-wrap");
  if (data.avatar) {
    const img = el("img", "profile-avatar");
    img.src = data.avatar;
    img.alt = "";
    wrap.appendChild(img);
  } else {
    const placeholder = el("div", "profile-avatar profile-avatar-placeholder", (data.username || "?").charAt(0).toUpperCase());
    placeholder.style.backgroundColor = `hsl(${nameHash(data.username || "?") % 360}, 55%, 38%)`;
    wrap.appendChild(placeholder);
  }
  window.applyAvatarRing(wrap.firstChild, data.avatarRing);
  if (presence) {
    const dot = el("span", "profile-presence");
    dot.dataset.status = presence;
    dot.title = presence;
    wrap.appendChild(dot);
  }
  return wrap;
}

function buildName(data, handlers) {
  const row = el("div", "profile-name-row");
  const name = el("span", "profile-name", data.username);
  if (handlers.decorateName) handlers.decorateName(name, data);
  row.appendChild(name);
  if (handlers.renderBadges) {
    const badges = el("span", "profile-badges");
    const node = handlers.renderBadges(data);
    if (node) badges.appendChild(node);
    row.appendChild(badges);
  }
  return row;
}

function buildHandle(data) {
  const parts = [data.handle ? `@${data.handle}` : data.username];
  if (data.pronouns) parts.push(data.pronouns);
  return el("div", "profile-handle", parts.join(" · "));
}

function buildMore(data, handlers, canBlock) {
  const more = el("details", "profile-more");
  const summary = el("summary", "profile-more-toggle", "⋯");
  summary.setAttribute("aria-label", "more actions");
  const menu = el("div", "profile-more-menu");
  if (canBlock && handlers.onBlock) {
    menu.appendChild(button("profile-block-btn", data.blockedByMe ? "unblock" : "block", () => {
      more.open = false;
      handlers.onBlock(data);
    }));
  }
  if (handlers.onReport) {
    menu.appendChild(button("profile-report-btn", "report", () => {
      more.open = false;
      handlers.onReport(data);
    }));
  }
  if (!menu.children.length) return null;
  more.append(summary, menu);
  return more;
}

function buildPresencePicker(data, handlers) {
  const options = handlers.presenceOptions;
  const picker = el("details", "profile-presence-picker");
  const summary = el("summary", "profile-presence-btn");
  summary.setAttribute("aria-haspopup", "menu");
  const current = el("span", "profile-presence-current");
  const chevron = el("i", "ti ti-chevron-down");
  chevron.setAttribute("aria-hidden", "true");
  summary.append(current, chevron);
  const menu = el("div", "profile-presence-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "choose status");
  const dot = (color) => el("span", `status-dot ${color}`);
  const items = options.map((option) => {
    const item = button("profile-presence-option", undefined, () => {
      picker.open = false;
      handlers.onSetPresence(option.value);
      render(option.value);
      const avatarDot = picker.closest(".profile")?.querySelector(".profile-presence");
      if (avatarDot) {
        avatarDot.dataset.status = option.value;
        avatarDot.title = option.value;
      }
      summary.focus();
    });
    item.dataset.value = option.value;
    item.setAttribute("role", "menuitemradio");
    item.tabIndex = -1;
    const text = el("span", "profile-presence-option-text");
    text.appendChild(el("span", "profile-presence-option-label", option.label));
    if (option.hint) text.appendChild(el("span", "profile-presence-option-hint", option.hint));
    const check = el("i", "ti ti-check profile-presence-check");
    check.setAttribute("aria-hidden", "true");
    item.append(dot(option.color), text, check);
    return item;
  });
  function render(value) {
    const option = options.find((o) => o.value === value) || options[0];
    current.replaceChildren(dot(option.color), el("span", null, option.label));
    summary.setAttribute("aria-label", `change status, currently ${option.label}`);
    for (const item of items) item.setAttribute("aria-checked", String(item.dataset.value === option.value));
  }
  menu.append(...items);
  menu.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  });
  picker.addEventListener("toggle", () => {
    summary.setAttribute("aria-expanded", String(picker.open));
    if (handlers.onLayout) handlers.onLayout();
    if (picker.open) (items.find((item) => item.getAttribute("aria-checked") === "true") || items[0]).focus();
  });
  picker.append(summary, menu);
  render(handlers.presence || data.status || "online");
  return picker;
}

function buildActions(data, mode, handlers, isSelf) {
  const actions = el("div", "profile-actions");
  if (isSelf) {
    const inCard = mode === "card";
    if (inCard && handlers.onSetPresence && handlers.presenceOptions?.length) {
      actions.appendChild(buildPresencePicker(data, handlers));
    }
    if (handlers.onEdit) actions.appendChild(button("profile-edit-btn", "edit profile", () => handlers.onEdit(data)));
    if (inCard && handlers.onSetStatus) actions.appendChild(button("profile-status-btn", "set status", () => handlers.onSetStatus(data)));
    return actions;
  }
  if (handlers.onMessage) {
    actions.appendChild(button("profile-message-btn", "message", () => handlers.onMessage(data)));
  }
  const more = buildMore(data, handlers, true);
  if (more) actions.appendChild(more);
  return actions;
}

function renderPlaceholder(root, data, mode, handlers) {
  root.className = `profile profile-${mode} profile-placeholder`;
  root.style.background = "";
  const banner = el("div", "profile-banner");
  const head = el("div", "profile-head");
  const wrap = el("div", "profile-avatar-wrap");
  const blank = el("div", "profile-avatar profile-avatar-placeholder profile-avatar-blocked", "?");
  wrap.appendChild(blank);
  const identity = el("div", "profile-identity");
  if (data.blockedByMe) {
    identity.appendChild(el("div", "profile-name-row", "blocked"));
    identity.appendChild(el("div", "profile-handle", data.handle ? `@${data.handle}` : data.username));
    const actions = el("div", "profile-actions");
    const more = buildMore(data, handlers, true);
    if (more) actions.appendChild(more);
    if (actions.children.length) identity.appendChild(actions);
  } else {
    identity.appendChild(el("div", "profile-name-row", data.username));
    identity.appendChild(el("div", "profile-unavailable", "this profile isn't available"));
  }
  head.append(wrap, identity);
  root.replaceChildren(banner, head);
}

const STATUS_DURATIONS = {
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000 - 5 * 60 * 1000,
};

export function statusExpiry(choice, now = Date.now()) {
  if (choice === "today") {
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return midnight.getTime();
  }
  return STATUS_DURATIONS[choice] ? now + STATUS_DURATIONS[choice] : null;
}

function buildStatus(data, handlers) {
  const status = el("div", "profile-status");
  const custom = data.customStatus;
  if (!custom || (!custom.emoji && !custom.text)) {
    status.hidden = true;
    return status;
  }
  if (custom.emoji) {
    const emoji = el("span", "profile-status-emoji");
    const node = handlers.renderEmoji ? handlers.renderEmoji(custom.emoji) : null;
    if (node) emoji.appendChild(node);
    else emoji.textContent = custom.emoji;
    status.appendChild(emoji);
  }
  if (custom.text) status.appendChild(el("span", "profile-status-text", custom.text));
  return status;
}

function buildProfileBadge(badge, handlers) {
  const wrap = el("span", "profile-badge profile-custom-badge");
  if (badge.color) wrap.dataset.badgeColor = badge.color;
  if (badge.emoji) {
    const icon = el("span", "profile-custom-badge-emoji");
    const node = handlers.renderEmoji ? handlers.renderEmoji(badge.emoji) : null;
    if (node) icon.appendChild(node);
    else icon.textContent = badge.emoji;
    wrap.appendChild(icon);
  }
  wrap.appendChild(el("span", "profile-badge-label", badge.label));
  return wrap;
}

export function renderProfile(root, data, mode, handlers = {}) {
  const presets = typeof window !== "undefined" ? window.NAME_COLORS : undefined;
  const list = handlers.presets || presets || [];
  if (data.unavailable || data.blockedByMe) {
    renderPlaceholder(root, data, mode, handlers);
    return;
  }
  const isSelf = handlers.isSelf ?? (handlers.self && data.handle ? String(handlers.self).toLowerCase() === String(data.handle).toLowerCase() : false);
  const theme = data.theme;
  const background = themeBackground(theme, list);
  root.className = `profile profile-${mode}`;
  if (background) {
    root.classList.add("has-theme");
    if (themeIsLight(theme, list)) root.classList.add("profile-light");
  }
  root.style.background = "";
  root.style.backgroundImage = background || "";

  const banner = buildBanner(data, list, false);
  const head = el("div", "profile-head");
  head.appendChild(buildAvatar(data, presenceOf(data, isSelf)));
  const identity = el("div", "profile-identity");
  identity.appendChild(buildName(data, handlers));
  identity.appendChild(buildHandle(data));
  head.appendChild(identity);
  if (mode === "full") head.appendChild(buildActions(data, mode, handlers, isSelf));

  const status = buildStatus(data, handlers);

  const children = [banner, head, status];

  const bio = el("div", "profile-bio", data.bio || "");
  bio.hidden = !data.bio;

  if (mode === "full") {
    const columns = el("div", "profile-columns");
    const about = el("div", "profile-about");
    about.appendChild(el("div", "profile-section-label", "about me"));
    about.appendChild(bio);
    const details = el("div", "profile-details");
    details.appendChild(el("div", "profile-section-label", "details"));
    if (handlers.renderBadges) {
      const badgeRow = el("div", "profile-detail-badges");
      const node = handlers.renderBadges(data);
      if (node) badgeRow.appendChild(node);
      for (const badge of data.profileBadges || []) badgeRow.appendChild(buildProfileBadge(badge, handlers));
      if (badgeRow.childNodes.length) details.appendChild(badgeRow);
    }
    if (!data.online && !isSelf) {
      details.appendChild(el("div", "profile-last-seen", data.lastSeen ? `last seen ${relativeTime(data.lastSeen)}` : "offline"));
    }
    columns.append(about, details);
    const fields = el("div", "profile-fields");
    fields.hidden = true;
    children.push(columns, fields);
  } else {
    children.push(bio);
    if (mode === "card") {
      children.push(buildActions(data, mode, handlers, isSelf));
      if (handlers.onViewFull) {
        children.push(button("profile-view-full", "view full profile", () => handlers.onViewFull(data)));
      }
    }
  }
  root.replaceChildren(...children);
  requestAnimationFrame(() => applyPlateTones(root, theme, list));
}
