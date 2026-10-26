import { Logger, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { IncomingMessage, ServerResponse } from "node:http";

type HttpRequest = IncomingMessage & { ip?: string; originalUrl?: string };

export function configureRequestLogging(app: INestApplication): void {
  const logger = new Logger("HTTP");
  const proxyHops = app.get(ConfigService).get<number>("TRUST_PROXY_HOPS") ?? 0;
  app.getHttpAdapter().getInstance().set("trust proxy", proxyHops);

  app.use((request: HttpRequest, _response: ServerResponse, next: () => void) => {
    const ip = request.ip ?? request.socket.remoteAddress ?? "unknown";
    logger.log(JSON.stringify({
      method: request.method,
      path: (request.originalUrl ?? request.url ?? "/").split("?")[0],
      ip: ip.startsWith("::ffff:") ? ip.slice(7) : ip,
    }));
    next();
  });
}
