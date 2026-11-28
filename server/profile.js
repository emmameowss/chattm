const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function parseThemePresetIds(source) {
  const ids = new Set();
  for (const match of String(source).matchAll(/value:\s*"([^"]+)"/g)) ids.add(match[1]);
  return ids;
}

export function validateTheme(input, presetIds) {
  const theme = input && typeof input === "object" ? input : {};
  const { top, bottom, preset } = theme;
  if (preset !== undefined && preset !== null && preset !== "") {
    if (typeof preset !== "string" || !presetIds.has(preset)) throw new Error("Unknown theme preset");
    return { top: null, bottom: null, preset };
  }
  const hasTop = top !== undefined && top !== null && top !== "";
  const hasBottom = bottom !== undefined && bottom !== null && bottom !== "";
  if (!hasTop && !hasBottom) return { top: null, bottom: null, preset: null };
  if (!hasTop || !hasBottom) throw new Error("Theme needs both a top and a bottom colour");
  if (typeof top !== "string" || typeof bottom !== "string" || !HEX_COLOR.test(top) || !HEX_COLOR.test(bottom)) {
    throw new Error("Theme colours must be hex like #aabbcc");
  }
  return { top: top.toLowerCase(), bottom: bottom.toLowerCase(), preset: null };
}

function clampFocus(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function validateFocus(x, y) {
  return { x: clampFocus(x), y: clampFocus(y) };
}

export function canViewProfile(viewerEmail, ownerEmail, hasBlock) {
  if (viewerEmail === ownerEmail) return true;
  return !(hasBlock(viewerEmail, ownerEmail) || hasBlock(ownerEmail, viewerEmail));
}

export function imageTypeOf(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: "image/png", ext: ".png" };
  }
  const gif = buffer.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") return { mime: "image/gif", ext: ".gif" };
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF"
      && buffer.subarray(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: ".webp" };
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) {
    return { mime: "image/jpeg", ext: ".jpg" };
  }
  return null;
}

export function profileUpdateRecipients(ownerEmail, viewers, { ownerInvisible, hasBlock }) {
  if (ownerInvisible) return [];
  return viewers.filter(viewer => viewer.email !== ownerEmail && canViewProfile(viewer.email, ownerEmail, hasBlock));
}
