window.nameplateBackground = function nameplateBackground(value) {
  if (!value) return null;
  const custom = /^custom:(#[0-9a-f]{6}):(#[0-9a-f]{6})$/i.exec(value);
  if (custom) return `linear-gradient(90deg, ${custom[1]}, ${custom[2]})`;
  const named = (window.NAME_COLORS || []).find((color) => color.value === value);
  if (!named) return null;
  if (!value.startsWith("flag:")) return named.gradient;
  const colors = named.gradient.match(/#[0-9a-f]{3,6}\b/gi);
  const stripes = colors.map((color, i) => `${color} ${(i * 100) / colors.length}% ${((i + 1) * 100) / colors.length}%`);
  return `linear-gradient(180deg, ${stripes.join(", ")})`;
};

window.makeNameplate = function makeNameplate(value) {
  const background = window.nameplateBackground(value);
  if (!background) return null;
  const plate = document.createElement("span");
  plate.className = "nameplate";
  plate.setAttribute("aria-hidden", "true");
  plate.style.backgroundImage = background;
  return plate;
};

window.applyAvatarRing = function applyAvatarRing(avatar, value) {
  const ring = window.nameplateBackground(value);
  avatar.classList.toggle("avatar-ring", !!ring);
  if (!ring) return;
  avatar.style.setProperty("--avatar-ring", ring);
  avatar.style.setProperty("--avatar-fill", avatar.style.backgroundColor || "var(--bg)");
};
