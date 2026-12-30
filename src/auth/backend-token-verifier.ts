import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { createHash } from 'node:crypto';
export type BackendIdentity = {
    userId: string;
    sessionId: string;
    expiresAt: number;
};
// Socket authentication reuses the central AuthService and its MongoDB session checks.
@Injectable()
export class BackendTokenVerifier {
    constructor(private readonly auth: AuthService) { }
    profile(userId: string) { return this.auth.me(userId); }
    mayUseTestBots(userId: string) { return this.auth.mayUseTestBots(userId); }
    private readonly cache = new Map<string, {
        identity: BackendIdentity;
        until: number;
    }>();
    private readonly pending = new Map<string, Promise<BackendIdentity>>();
    async verify(token: unknown): Promise<BackendIdentity> {
        if (typeof token !== 'string' ||
            token.length > 4096 ||
            !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
            throw new UnauthorizedException();
        const key = createHash('sha256').update(token).digest('hex');
        const cached = this.cache.get(key);
        if (cached && cached.until > Date.now())
            return cached.identity;
        this.cache.delete(key);
        const existing = this.pending.get(key);
        if (existing)
            return existing;
        const operation = this.read(token)
            .then((identity) => {
            if (this.cache.size >= 1024)
                this.cache.delete(this.cache.keys().next().value!);
            this.cache.set(key, {
                identity,
                until: Math.min(identity.expiresAt, Date.now() + 1000),
            });
            return identity;
        })
            .finally(() => this.pending.delete(key));
        this.pending.set(key, operation);
        return operation;
    }
    private async read(token: string): Promise<BackendIdentity> {
        const body = await this.auth.introspect(token);
        if (body.authenticated !== true ||
            typeof body.userId !== 'string' ||
            !/^(?:[1-9]\d{0,18}|[a-f\d]{24})$/i.test(body.userId) ||
            typeof body.sessionId !== 'string' ||
            !/^[a-f\d-]{36}$/i.test(body.sessionId) ||
            typeof body.expiresAt !== 'number' ||
            !Number.isFinite(body.expiresAt) ||
            body.expiresAt <= Date.now())
            throw new UnauthorizedException();
        return {
            userId: body.userId,
            sessionId: body.sessionId,
            expiresAt: body.expiresAt,
        };
    }
}
