import { io } from "../context.js";
import { getSetting, addActionLog, setSetting, getRole } from "../db/index.js";

export let maintenance = getSetting("maintenance") === "1";

export let reason = getSetting("maintenance_reason") ?? "";

let maintenanceUntil = Number(getSetting("maintenance_until")) || null;

let maintenanceTimer = null;

const MAINTENANCE_ROLES = ["mod", "admin", "owner"];

export const MAX_MAINTENANCE_MINUTES = 7 * 24 * 60;

export function canBypassMaintenance(role) {
  return MAINTENANCE_ROLES.includes(role);
}

export function maintenanceState() {
  return { maintenance, reason, until: maintenance ? maintenanceUntil : null };
}

export function scheduleMaintenanceEnd() {
  clearTimeout(maintenanceTimer);
  maintenanceTimer = null;
  if (!maintenance || !maintenanceUntil) return;
  const delay = maintenanceUntil - Date.now();
  if (delay <= 0) {
    endMaintenanceOnSchedule();
    return;
  }
  maintenanceTimer = setTimeout(scheduleMaintenanceEnd, Math.min(delay, 2 ** 31 - 1));
}

function endMaintenanceOnSchedule() {
  const previousReason = reason;
  disableMaintenance();
  try {
    addActionLog({
      actorEmail: "system",
      actorUsername: "system",
      actorRole: "system",
      action: "maintenance.disable",
      category: "settings",
      target: "maintenance",
      details: { source: "schedule", previousReason: previousReason || null },
    });
  } catch (error) {
    console.error("failed to record scheduled maintenance end:", error);
  }
}

export function enableMaintenance(newReason, until) {
  maintenance = true;
  reason = newReason;
  maintenanceUntil = until;
  setSetting("maintenance", "1");
  setSetting("maintenance_reason", reason);
  setSetting("maintenance_until", until ? String(until) : "");
  scheduleMaintenanceEnd();
  io.emit("status", `maintenance mode: ${reason}`);
  for (const socket of io.sockets.sockets.values()) {
    if (canBypassMaintenance(getRole(socket.userEmail))) continue;
    socket.emit("maintenance", true);
    setTimeout(() => socket.disconnect(true), 2000);
  }
}

export function updateMaintenanceReason(newReason) {
  reason = newReason;
  setSetting("maintenance_reason", reason);
  io.emit("status", `maintenance mode: ${reason}`);
}

export function disableMaintenance() {
  maintenance = false;
  reason = "";
  maintenanceUntil = null;
  setSetting("maintenance", "0");
  setSetting("maintenance_reason", "");
  setSetting("maintenance_until", "");
  scheduleMaintenanceEnd();
  io.emit("status", "");
}
