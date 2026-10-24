import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { AuthService } from "./auth.service.js";

export interface AuthenticatedRequest {
  headers: { authorization?: string };
  userId: string;
}

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");

    if (!match) {
      throw new UnauthorizedException("로그인이 필요합니다.");
    }

    request.userId = await this.auth.authenticateAccessToken(match[1]);
    return true;
  }
}
