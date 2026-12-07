import { createPrivateChannelStore } from "../private-channels.js";
import { db } from "./connection.js";

export const pcStore = createPrivateChannelStore(db);
