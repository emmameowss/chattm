import { readFile } from "fs/promises";
import { resolve, normalize, sep, extname } from "path";
import { types } from "../lib/http.js";

export async function handleStaticRoutes(req, res, url) {
  if (req.method === "GET") {
    const filePath = url.pathname;
    try {
      const publicDir = resolve(process.cwd(), "../app/public");
      const resolvedPath = resolve(publicDir, `.${normalize(filePath)}`);
      if (
        resolvedPath !== publicDir &&
        !resolvedPath.startsWith(`${publicDir}${sep}`)
      ) {
        res.writeHead(403);
        res.end("forbidden");
        return true;
      }
      const data = await readFile(resolvedPath);
      const ext = extname(filePath);
      res.writeHead(200, { "content-type": types[ext] || "text/plain", "cache-control": "no-cache" });
      res.end(data);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(404);
        res.end("not found");
      }
    }
    return true;
  }
  return false;
}
