import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { IMAGE_NAME } from "../daemon/chat-images.ts";
import { streamFile, type Authorize } from "./server.ts";
import { log } from "./log.ts";
import { messageOf } from "../core/errors.ts";
import { mimeTypeForPath } from "../core/mime.ts";
import { writeFileAtomic } from "./json-file.ts";

const typeOf = (name: string) => mimeTypeForPath(name);

export type ImageRoute = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;

export function chatImageRoute(opts: {
  prefix: string;
  dir: string;
  authorize: Authorize;
  denied: 401 | 403;
  fetchRemote?: (name: string) => Promise<Buffer | null>;
}): ImageRoute {
  return (req, res, url) => {
    if (!url.pathname.startsWith(opts.prefix)) return false;
    const name = url.pathname.slice(opts.prefix.length);
    const end = (status: number): true => {
      res.writeHead(status).end();
      return true;
    };
    if (req.method !== "GET") return end(405);
    if (!opts.authorize(req, url).ok) return end(opts.denied);
    if (!IMAGE_NAME.test(name)) return end(404);
    const file = join(opts.dir, name);
    const send = () => {
      res.writeHead(200, { "content-type": typeOf(name), "cache-control": "private, max-age=31536000, immutable", "access-control-allow-origin": "*" });
      streamFile(res, file, { logEvent: "chat-images:read-failed" });
    };
    if (existsSync(file)) {
      send();
      return true;
    }
    if (!opts.fetchRemote) return end(404);
    void opts.fetchRemote(name).then(
      (data) => {
        if (!data) return void end(404);
        try {
          writeFileAtomic(file, data);
        } catch (err) {
          log.error("chat-images:keep-failed", { name, error: messageOf(err) });
          return void res.writeHead(200, { "content-type": typeOf(name), "access-control-allow-origin": "*" }).end(data);
        }
        send();
      },
      () => void end(502),
    );
    return true;
  };
}
