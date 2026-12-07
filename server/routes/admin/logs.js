import { getRole, getActionLogs } from "../../db/index.js";
import { getRequestUser } from "../../services/auth.js";

export async function handleAdminLogRoutes(req, res, url) {
  if (url.pathname === "/admin/logs/data" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["admin", "owner"].includes(role)) {
      res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return true;
    }

    const categories = new Set(["accounts", "content", "customization", "emoji", "moderation", "settings", "verification"]);
    const rawCategory = url.searchParams.get("category") || "";
    if (rawCategory && !categories.has(rawCategory)) {
      res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "invalid category" }));
      return true;
    }
    const parseBound = value => {
      if (value === null || value === "") return null;
      const number = Number(value);
      return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
    };
    const from = parseBound(url.searchParams.get("from"));
    const to = parseBound(url.searchParams.get("to"));
    if (Number.isNaN(from) || Number.isNaN(to) || (from !== null && to !== null && to < from)) {
      res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "invalid date range" }));
      return true;
    }
    const page = Math.min(1_000_000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
    const result = getActionLogs({
      page,
      pageSize: 50,
      search: url.searchParams.get("search") || "",
      category: rawCategory,
      from,
      to,
    });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ...result, totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)) }));
    return true;
  }
  return false;
}
