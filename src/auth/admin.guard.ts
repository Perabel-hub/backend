import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticatedRequest } from './auth.guard.js';

export function adminUserIds(value: unknown): string[] {
  return typeof value === 'string' ? value.split(',').map(id => id.trim().toLowerCase()).filter(id => /^(?:[1-9]\d{0,18}|[a-f0-9]{24})$/i.test(id)) : [];
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}
  canActivate(context: ExecutionContext): boolean {
    const { userId } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!userId || !adminUserIds(this.config.get('ADMIN_USER_IDS')).includes(userId)) {
      throw new ForbiddenException('관리자 권한이 필요합니다.');
    }
    return true;
  }
}
