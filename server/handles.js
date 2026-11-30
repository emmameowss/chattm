export const HANDLE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

const HANDLE_PATTERN = /^[a-z0-9_-]{4,20}$/;

export function normalizeHandle(input) {
  return String(input ?? "").trim().replace(/^@/, "").toLowerCase();
}

export function isValidHandle(handle) {
  return typeof handle === "string" && HANDLE_PATTERN.test(handle);
}

export function deriveHandle(name, isTaken) {
  let base = String(name ?? "")
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/[_-]{2,}/g, (run) => run[0])
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 20);
  if (base.length < 4) base = base ? `user_${base}` : "user";
  let candidate = base;
  for (let n = 2; isTaken(candidate); n++) {
    candidate = base.slice(0, 20 - String(n).length) + n;
  }
  return candidate;
}

export function clerkHandleAction({ clerkHandle, email, holder }) {
  if (!isValidHandle(clerkHandle)) return "none";
  if (!holder) return "take";
  if (holder.email === email) return "same";
  return holder.confirmed ? "conflict" : "reassign";
}
