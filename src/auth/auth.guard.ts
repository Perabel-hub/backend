import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";

export interface AuthenticatedRequest {
  headers: { authorization?: string };
  userId: string;
}

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");

    if (!match) {
      throw new UnauthorizedException("로그인이 필요합니다.");
    }

    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown; exp?: unknown }>(match[1]);
      if (typeof payload.sub !== "string" || !/^[a-f\d]{24}$/i.test(payload.sub) || typeof payload.exp !== "number") {
        throw new Error("Invalid access token claims");
      }
      request.userId = payload.sub;
      return true;
    } catch {
      throw new UnauthorizedException("유효하지 않거나 만료된 로그인입니다.");
    }
  }
}
