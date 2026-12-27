import { Injectable, Logger } from '@nestjs/common';
import type { Socket } from 'socket.io';
@Injectable()
export class CommunicationLogger {
    private readonly logger = new Logger('Communication');
    private sanitize(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
        if (typeof value === 'string')
            return value.slice(0, 4000);
        if (typeof value === 'bigint')
            return value.toString();
        if (typeof value === 'function')
            return '[callback]';
        if (!value || typeof value !== 'object')
            return value;
        if (Buffer.isBuffer(value))
            return `[Buffer: ${value.length} bytes]`;
        if (depth >= 8)
            return '[max depth]';
        if (seen.has(value))
            return '[circular]';
        seen.add(value);
        const result = Array.isArray(value)
            ? value.slice(0, 50).map((item) => this.sanitize(item, seen, depth + 1))
            : Object.fromEntries(Object.entries(value)
                .slice(0, 100)
                .map(([key, item]) => [
                key,
                /^text$|photo|avatar|password|passwd|secret|token|authorization|cookie|code|verifier|state|url|api[-_]?key/i.test(key)
                    ? '[REDACTED]'
                    : this.sanitize(item, seen, depth + 1),
            ]));
        seen.delete(value);
        return result;
    }
    record(fields: Record<string, unknown>) {
        this.logger.log(JSON.stringify({
            timestamp: new Date().toISOString(),
            ...(this.sanitize(fields) as object),
        }));
    }
    socket(client: Socket) {
        const context = {
            transport: 'socket.io',
            ip: client.handshake.address,
            socketId: client.id,
        };
        this.record({
            ...context,
            direction: 'in',
            event: 'connect',
            query: client.handshake.query,
        });
        // Packet middleware sees the acknowledgement callback; catch-all listeners do not.
        client.use((packet, next) => {
            const [event, ...args] = packet;
            this.record({
                ...context,
                direction: 'in',
                event,
                payload: args.filter((arg) => typeof arg !== 'function'),
            });
            const last = packet.length - 1;
            const ack = packet[last];
            if (typeof ack === 'function') {
                packet[last] = (...response: unknown[]) => {
                    this.record({
                        ...context,
                        direction: 'out',
                        event,
                        kind: 'ack',
                        payload: response,
                    });
                    ack(...response);
                };
            }
            next();
        });
        client.onAnyOutgoing((event, ...args) => {
            this.record({ ...context, direction: 'out', event, payload: args });
        });
        client.on('disconnect', (reason) => {
            this.record({ ...context, direction: 'in', event: 'disconnect', reason });
        });
        client.on('error', (error: Error) => {
            this.record({
                ...context,
                direction: 'in',
                event: 'error',
                message: error.message,
            });
        });
    }
}
