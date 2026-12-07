import { ownBadgeState, pickOwnCatalogBadge, removeOwnCatalogBadge, setOwnBadgeHidden, setOwnBadgeOrder } from "../../services/badges.js";

export function attachBadgeHandlers(socket, ackHandler) {
  ackHandler("getMyBadges", () => ownBadgeState(socket.userEmail));

  ackHandler("pickBadge", ({ catalogId }) => pickOwnCatalogBadge(socket.userEmail, catalogId));

  ackHandler("removeMyBadge", ({ id }) => removeOwnCatalogBadge(socket.userEmail, id));

  ackHandler("setMyBadgeHidden", ({ id, hidden }) => setOwnBadgeHidden(socket.userEmail, id, hidden));

  ackHandler("setMyBadgeOrder", ({ ids }) => setOwnBadgeOrder(socket.userEmail, ids));
}
