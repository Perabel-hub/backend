import type { Server, Socket } from 'socket.io';
import type { BackendTokenVerifier } from '../auth/backend-token-verifier.js';
import type { CommunicationLogger } from '../logging/communication-logger.service.js';
import { allowGuestPacket } from './guest-access.js';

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
                .catch(() => next(new Error('UNAUTHORIZED')));
        });
    }
    private expireAt(client: Socket, expiresAt: number) {
        clearTimeout(this.authTimers.get(client.id));
        const timer = setTimeout(() => {
            if (expiresAt <= Date.now()) {
                client.emit('auth:expired');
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
                .catch(() => {
                if (client.connected && token === client.handshake.auth?.token) {
                    client.emit('auth:expired');
                    client.disconnect(true);
                }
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
                throw new Error('Session changed');
            client.handshake.auth.token = data.token;
            Object.assign(client.data, identity);
            this.expireAt(client, identity.expiresAt);
            return { success: true };
        }
        catch {
            client.emit('auth:expired');
            client.disconnect(true);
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
        client.use((_packet, next) => {
            const token = client.handshake.auth?.token;
            void this.auth
                .verify(token)
                .then(() => {
                if (client.connected)
                    next();
            })
                .catch(() => {
                // A renewal can finish while an older validation request is in flight.
                if (token !== client.handshake.auth?.token) {
                    void this.auth
                        .verify(client.handshake.auth?.token)
                        .then(() => {
                        if (client.connected)
                            next();
                    })
                        .catch(() => {
                        client.emit('auth:expired');
                        client.disconnect(true);
                    });
                }
                else {
                    client.emit('auth:expired');
                    client.disconnect(true);
                }
            });
        });
        this.communicationLogger.socket(client);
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
