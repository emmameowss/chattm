window.BACKGROUND_SOLIDS = [
  { value: "solid:pink", label: "pink", color: "#e88aa2" },
  { value: "solid:purple", label: "purple", color: "#8f6fd1" },
  { value: "solid:blue", label: "blue", color: "#4f7fd9" },
  { value: "solid:teal", label: "teal", color: "#2f9e94" },
  { value: "solid:green", label: "green", color: "#5aa356" },
  { value: "solid:orange", label: "orange", color: "#e08a3c" },
  { value: "solid:red", label: "red", color: "#d0504a" },
  { value: "solid:navy", label: "navy", color: "#1b2a4a" },
  { value: "solid:plum", label: "plum", color: "#3d1f3a" },
  { value: "solid:forest", label: "forest", color: "#1e3a2a" },
  { value: "solid:charcoal", label: "charcoal", color: "#2a2a2e" },
  { value: "solid:cream", label: "cream", color: "#f3ead8" },
];

window.BACKGROUND_DIRECTIONS = ["180deg", "135deg", "90deg", "45deg", "radial"];

window.backgroundCss = function backgroundCss(bg) {
  if (!bg) return null;
  if (bg.preset) {
    const solid = window.BACKGROUND_SOLIDS.find((s) => s.value === bg.preset);
    if (solid) return solid.color;
    const named = (window.NAME_COLORS || []).find((c) => c.value === bg.preset);
    return named ? named.gradient.replace("90deg", "180deg") : null;
  }
  if (!Array.isArray(bg.colors) || !bg.colors.length) return null;
  if (bg.colors.length === 1) return bg.colors[0];
  if (bg.direction === "radial") return `radial-gradient(circle at center, ${bg.colors.join(", ")})`;
  return `linear-gradient(${bg.direction || "180deg"}, ${bg.colors.join(", ")})`;
};

window.applySiteBackground = function applySiteBackground(state) {
  const root = document.documentElement;
  const css = window.backgroundCss(state?.background);
  root.classList.toggle("has-bg", !!css);
  if (css) root.style.setProperty("--site-bg", css);
  else root.style.removeProperty("--site-bg");
  root.style.setProperty("--panel-alpha", String((state?.strength ?? 70) / 100));
};

window.applySiteBackground(window.INITIAL_BACKGROUND || {});
