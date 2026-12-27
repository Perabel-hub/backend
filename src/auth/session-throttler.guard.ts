import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { ThrottlerGuard } from "@nestjs/throttler";
import { JWT_AUDIENCE, JWT_ISSUER } from "#src/constants.js";
import { isAuthTokenPayload } from "./auth-token.js";

/**
 * The frontend server proxies browser requests, so limiting by IP would make all users
 * share one allowance. Requests with a genuine refresh token are counted per login session;
 * anything else still falls back to the IP address.
 */
@Injectable()
export class SessionThrottlerGuard extends ThrottlerGuard {
  @Inject(JwtService) private readonly jwt!: JwtService;
  @Inject(ConfigService) private readonly config!: ConfigService;

  protected override async getTracker(request: { ip: string; body?: { refreshToken?: unknown } }): Promise<string> {
    const token = request.body?.refreshToken;
    if (typeof token === "string" && token.length <= 4096) {
      try {
        const payload: unknown = await this.jwt.verifyAsync(token, {
          secret: this.config.getOrThrow<string>("REFRESH_JWT_SECRET"),
          algorithms: ["HS256"],
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        });
        if (isAuthTokenPayload(payload, "refresh")) return `session:${payload.sid}`;
      } catch {
        // Forged and expired tokens count against the sender's IP.
      }
    }
    return request.ip;
  }
}
