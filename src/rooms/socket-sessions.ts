import { UnauthorizedException } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import type { BackendTokenVerifier } from '../auth/backend-token-verifier.js';
import type { CommunicationLogger } from '../logging/communication-logger.service.js';
import { allowGuestPacket } from './guest-access.js';

// Only an explicit rejection ends a login. A database outage must leave the match connected.
const isRejected = (error: unknown) => error instanceof UnauthorizedException;

export class SocketSessions {
    private readonly authTimers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(private readonly auth: BackendTokenVerifier, private readonly communicationLogger: CommunicationLogger) {}

    private readonly accountConnections = new Map<string, Socket>();
    private readonly guestConnections = new Set<string>();
    presence() {
        return {
            guests: this.guestConnections.size,
            users: [...this.accountConnections.values()].filter(client => client.connected).map(client => ({
                userId: client.data.userId as string,
                roomCode: (client.data.roomCode as string | undefined) ?? null,
                connectedAt: client.data.connectedAt as number,
            })),
        };
    }
    afterInit(server: Server) {
        server.use((client, next) => {
            if (client.handshake.auth?.guest === true && !client.handshake.auth?.token) {
                client.data.guest = true;
                next();
                return;
            }
            void this.auth
                .verify(client.handshake.auth?.token)
                .then((identity) => {
                Object.assign(client.data, identity);
                next();
            })
                .catch(error => next(new Error(isRejected(error) ? 'UNAUTHORIZED' : 'AUTH_UNAVAILABLE')));
        });
    }
    private expireAt(client: Socket, expiresAt: number) {
        clearTimeout(this.authTimers.get(client.id));
        const timer = setTimeout(() => {
            if (expiresAt <= Date.now()) {
                // The access token was not renewed in time. The client reconnects with a new one,
                // and only a rejected session signs the user out.
                client.disconnect(true);
                return;
            }
            const token = client.handshake.auth?.token;
            void this.auth
                .verify(token)
                .then((identity) => {
                if (client.connected && token === client.handshake.auth?.token)
                    this.expireAt(client, identity.expiresAt);
            })
                .catch(error => {
                if (!client.connected || token !== client.handshake.auth?.token) return;
                if (isRejected(error)) this.reject(client);
                else this.expireAt(client, expiresAt);
            });
        }, Math.max(1, Math.min(5000, expiresAt - Date.now())));
        timer.unref();
        this.authTimers.set(client.id, timer);
    }

    async refreshAuth(client: Socket, data: { token?: unknown }) {
        try {
            const identity = await this.auth.verify(data?.token);
            if (identity.sessionId !== client.data.sessionId ||
                identity.userId !== client.data.userId)
                throw new UnauthorizedException('Session changed');
            client.handshake.auth.token = data.token;
            Object.assign(client.data, identity);
            this.expireAt(client, identity.expiresAt);
            return { success: true };
        }
        catch (error) {
            if (isRejected(error)) this.reject(client);
            return { success: false };
        }
    }
    handleConnection(client: Socket) {
        client.data.connectedAt = Date.now();
        if (client.data.guest) {
            this.guestConnections.add(client.id);
            client.use((packet, next) => allowGuestPacket(packet, next));
            void client.join('lobby');
            return;
        }
        const userId = client.data.userId as string;
        const previous = this.accountConnections.get(userId);
        this.accountConnections.set(userId, client);
        if (previous && previous !== client) {
            previous.emit('auth:replaced');
            previous.disconnect(true);
        }
        this.expireAt(client, client.data.expiresAt as number);
        client.use((packet, next) => { void this.authorize(client, packet, next); });
        this.communicationLogger.socket(client);
    }

    private reject(client: Socket) {
        client.emit('auth:expired');
        client.disconnect(true);
    }

    private async authorize(client: Socket, packet: unknown[], next: () => void) {
        const token = client.handshake.auth?.token;
        try {
            try {
                await this.auth.verify(token);
            } catch (error) {
                // A renewal can finish while an older validation request is in flight.
                if (token === client.handshake.auth?.token) throw error;
                await this.auth.verify(client.handshake.auth?.token);
            }
        } catch (error) {
            if (isRejected(error)) return this.reject(client);
            const acknowledge = packet.at(-1);
            if (typeof acknowledge === 'function')
                acknowledge({ success: false, retryable: true, message: '서버 응답이 늦어지고 있어요. 잠시 후 다시 시도해 주세요.' });
            return;
        }
        if (client.connected) next();
    }

    disconnect(client: Socket) {
        if (client.data.guest) { this.guestConnections.delete(client.id); return; }
        const userId = client.data.userId as string;
        if (this.accountConnections.get(userId) === client)
            this.accountConnections.delete(userId);
        clearTimeout(this.authTimers.get(client.id));
        this.authTimers.delete(client.id);
    }

    destroy() {
        this.accountConnections.clear();
        this.guestConnections.clear();
        this.authTimers.forEach(clearTimeout);
        this.authTimers.clear();
    }
}
