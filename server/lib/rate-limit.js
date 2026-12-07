export const rateLimits = new Map();

export function checkRateLimit(ip, key, max, windowMs) {
  const now = Date.now();
  const k = `${ip}:${key}`;
  const timestamps = (rateLimits.get(k) ?? []).filter(
    (t) => now - t < windowMs,
  );
  if (timestamps.length >= max) return false;
  timestamps.push(now);
  rateLimits.set(k, timestamps);
  return true;
}
