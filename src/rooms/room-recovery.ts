import type { GameRoom } from './room.types.js';

export class RoomRecovery {
    private readonly pausedAt = new WeakMap<GameRoom, number>();

    paused(room: GameRoom) { return this.pausedAt.get(room); }
    restore(room: GameRoom, at?: number) {
        if (at !== undefined) this.pausedAt.set(room, at);
        else this.pause(room);
    }

    /** Stops every clock of the match. It runs on once nobody is away or still loading. */
    pause(room: GameRoom) {
        if (room.status !== 'playing' || this.pausedAt.has(room)) return;
        const pausedAt = Date.now();
        this.pausedAt.set(room, pausedAt);
        if (room.boardGame && room.boardGame.phase !== 'finished') room.boardGame.pausedAt = pausedAt;
        if (room.gomoku?.phase === 'playing') room.gomoku.pausedAt = pausedAt;
        if (room.tableGame?.phase === 'playing') room.tableGame.pausedAt = pausedAt;
    }

    suspend(room: GameRoom, id: string, deadline: number) {
        this.pause(room);
        room.disconnected ??= {};
        room.disconnected[id] = deadline;
        return room;
    }

    resume(room: GameRoom | undefined, oldId: string, newId: string) {
        if (!room ||
            !room.disconnected?.[oldId] ||
            room.disconnected[oldId] <= Date.now())
            throw new Error('복귀 대기 시간이 지났어요.');
        // Replace socket identity everywhere, including turn ownership.
        const replace = (value: unknown): unknown => {
            if (value === oldId)
                return newId;
            if (Array.isArray(value))
                return value.map(replace);
            if (value && typeof value === 'object')
                return Object.fromEntries(Object.entries(value).map(([key, item]) => [
                    key === oldId ? newId : key,
                    replace(item),
                ]));
            return value;
        };
        room.players = room.players.map((id) => (id === oldId ? newId : id));
        room.spectatorIds = room.spectatorIds.map((id) => id === oldId ? newId : id);
        room.returnedIds = (room.returnedIds ?? []).map((id) => id === oldId ? newId : id);
        room.readyPlayerIds = room.readyPlayerIds.map((id) => id === oldId ? newId : id);
        if (room.hostId === oldId)
            room.hostId = newId;
        room.chat = room.chat.map((message) => ({
            ...message,
            playerId: message.playerId === oldId ? newId : message.playerId,
        }));
        room.memberProfiles = replace(room.memberProfiles ?? {}) as GameRoom['memberProfiles'];
        room.gomokuSeats = replace(room.gomokuSeats) as GameRoom['gomokuSeats'];
        room.disconnected = replace(room.disconnected) as Record<string, number>;
        room.loading = replace(room.loading) as GameRoom['loading'];
        room.gomoku = replace(room.gomoku) as GameRoom['gomoku'];
        room.boardGame = replace(room.boardGame) as GameRoom['boardGame'];
        room.tableGame = replace(room.tableGame) as GameRoom['tableGame'];
        delete room.disconnected![newId];
        this.unpause(room);
        return room;
    }
    unpause(room: GameRoom) {
        if (room.loading || Object.keys(room.disconnected ?? {}).length)
            return;
        const since = this.pausedAt.get(room);
        const drawClock = (room.gomoku ?? room.boardGame)?.drawClock;
        if (since !== undefined && drawClock) drawClock.expiresAt += Date.now() - since;
        if (since !== undefined && room.gomoku?.endsAt)
            room.gomoku.endsAt += Date.now() - since;
        if (room.gomoku) {
            if (since !== undefined) {
                const until = room.gomoku.finishedAt ?? Date.now();
                room.gomoku.pausedDurationMs = (room.gomoku.pausedDurationMs ?? 0) + Math.max(0, until - since);
            }
            room.gomoku.pausedAt = null;
        }
        if (room.boardGame) {
            const g = room.boardGame;
            if (since !== undefined) {
                if (g.endsAt) g.endsAt += Date.now() - since;
                g.pausedDurationMs = (g.pausedDurationMs ?? 0) + Math.max(0, (g.finishedAt ?? Date.now()) - since);
            }
            g.pausedAt = null;
        }
        if (room.tableGame) {
            const g = room.tableGame;
            if (since !== undefined) {
                const paused = Date.now() - since;
                if (g.endsAt) g.endsAt += paused;
                if (g.wakeAt) g.wakeAt += paused;
                g.pausedDurationMs = (g.pausedDurationMs ?? 0) + Math.max(0, (g.finishedAt ?? Date.now()) - since);
            }
            g.pausedAt = null;
        }
        this.pausedAt.delete(room);
    }
}
