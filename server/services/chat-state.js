import { getSetting } from "../db/index.js";

export let chatMuted = getSetting("chat_muted") === "1";

export let statsDisabled = getSetting("stats_disabled") === "1";

export let status = "";

export function setChatMuted(muted) {
  chatMuted = muted;
}

export function setStatsDisabled(disabled) {
  statsDisabled = disabled;
}
