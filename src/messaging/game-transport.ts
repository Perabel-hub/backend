import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { connect, JSONCodec, type NatsConnection } from 'nats';
import type { GameRoom } from '../rooms/room.types.js';
import type { GameType } from '../games/catalog.js';
export const SUBJECT_PREFIX = 'perabel.games.v1';
export type GameOperation = 'start' | 'gomokuMove' | 'gomokuResign' | 'gomokuUndo' | 'gomokuDraw' | 'boardMove' | 'boardResign' | 'tableAction' | 'advance';
export interface GameRequest {
    version: 1;
    gameType: GameType;
    operation: GameOperation;
    room: GameRoom;
    actor: string;
    data?: unknown;
}
export type GameReply = {
    success: true;
    room: GameRoom;
} | {
    success: false;
    message: string;
};
export function natsOptions(name: string) {
    return {
        servers: (process.env.NATS_SERVERS || 'nats://127.0.0.1:4222').split(','),
        name,
        token: process.env.NATS_TOKEN || undefined,
        waitOnFirstConnect: true,
        maxReconnectAttempts: -1,
        reconnectTimeWait: 1000,
        timeout: 3000,
    };
}
@Injectable()
export class GameTransport implements OnModuleInit, OnModuleDestroy {
    private connection?: NatsConnection;
    private readonly codec = JSONCodec<GameRequest | GameReply>();
    private connected = false;
    isConnected() { return this.connected && !!this.connection && !this.connection.isClosed(); }
    async onModuleInit() {
        // Authentication tests can boot without NATS; production never bypasses it.
        if (process.env.NODE_ENV === 'test')
            return;
        this.connection = await connect(natsOptions('perabel-central'));
        this.connected = true;
        void this.trackStatus(this.connection);
    }
    private async trackStatus(connection: NatsConnection) {
        for await (const { type } of connection.status()) {
            if (type === 'disconnect') this.connected = false;
            if (type === 'reconnect') this.connected = true;
        }
    }
    private stats = new Map<GameType, { requests: number; errors: number; lastMs: number }>();
    private checks = new Map<GameType, { until: number; result: Promise<string> }>();
    async health(type: GameType) {
        let check = this.checks.get(type);
        if (!check || check.until < Date.now()) {
            const result = this.probe(type);
            check = { result, until: Date.now() + 5000 };
            this.checks.set(type, check);
        }
        return { status: await check.result, ...this.stats.get(type) };
    }
    private async probe(type: GameType) {
        if (!this.connection || !this.isConnected()) return 'offline';
        try {
            const reply = await this.connection.request(SUBJECT_PREFIX + '.' + type + '.health', new Uint8Array(), {timeout: 900});
            const body = JSON.parse(Buffer.from(reply.data).toString());
            return body.type === type && body.protocol === 1 ? 'ready' : 'incompatible';
        } catch { return 'unknown'; } // Includes workers predating the health subject.
    }
    async request(request: GameRequest): Promise<GameRoom> {
        const stats = this.stats.get(request.gameType) ?? { requests: 0, errors: 0, lastMs: 0 };
        this.stats.set(request.gameType, stats);
        stats.requests++;
        const start = performance.now();
        try { return await this.dispatch(request); }
        catch (error) { stats.errors++; throw error; }
        finally { stats.lastMs = Math.round(performance.now() - start); }
    }
    private async dispatch(request: GameRequest): Promise<GameRoom> {
        if (!this.connection || this.connection.isClosed())
            throw new Error('게임 서버 연결을 확인해 주세요.');
        try {
            const response = await this.connection.request(`${SUBJECT_PREFIX}.${request.gameType}.command`, this.codec.encode(request), { timeout: 5000 });
            const reply = this.codec.decode(response.data) as GameReply;
            if (!reply.success)
                throw new Error(reply.message);
            if (reply.room?.id !== request.room.id || reply.room.gameType !== request.gameType)
                throw new Error('게임 서버 응답이 올바르지 않습니다.');
            return reply.room;
        }
        catch (error) {
            if (error instanceof Error && ['503', 'TIMEOUT', 'CONNECTION_CLOSED'].includes((error as Error & {
                code?: string;
            }).code ?? ''))
                throw new Error('해당 게임 서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.');
            throw error;
        }
    }
    async onModuleDestroy() { await this.connection?.drain(); }
}
