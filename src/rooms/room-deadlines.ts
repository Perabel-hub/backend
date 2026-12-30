import { activeGame, duelGame } from './game-snapshot.js';
import type { GameRoom } from './room.types.js';
import type { RoomsService } from './rooms.service.js';

export class RoomDeadlines {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private stopped = false;

    constructor(
        private readonly rooms: RoomsService,
        private readonly broadcastRoom: (room: GameRoom) => void,
        private readonly broadcastList: () => void,
    ) {}

    cancel(code: string) {
        clearTimeout(this.timers.get(code));
        this.timers.delete(code);
    }

    schedule(room: GameRoom) {
        const code = room.roomCode;
        this.cancel(code);
        if (this.stopped || Object.keys(room.disconnected ?? {}).length) return;
        if (room.loading) {
            const timer = setTimeout(() => {
                this.timers.delete(code);
                if (this.stopped || this.rooms.findOne(code) !== room) return;
                this.rooms.endLoading(room);
                this.broadcastRoom(room);
            }, Math.max(1, room.loading.until - Date.now()));
            timer.unref();
            this.timers.set(code, timer);
            return;
        }
        const game = activeGame(room);
        const endsAt = duelGame(room)?.drawClock?.expiresAt ?? room.tableGame?.wakeAt ?? game?.endsAt;
        if (!endsAt || room.status !== 'playing' || (game?.phase !== 'playing' && game?.phase !== 'setup')) return;
        const timer = setTimeout(() => void this.advance(room), Math.max(1, endsAt - Date.now()));
        timer.unref();
        this.timers.set(code, timer);
    }

    private async advance(room: GameRoom) {
        const code = room.roomCode;
        this.timers.delete(code);
        const previousStatus = room.status;
        let updated: GameRoom;
        try {
            updated = await this.rooms.gameCommand(code, '', 'advance');
        } catch {
            // A newer broadcast may already have scheduled the next turn.
            if (!this.stopped && !this.timers.has(code) && this.rooms.findOne(code) === room) {
                const retry = setTimeout(() => this.broadcastRoom(room), 1000);
                retry.unref();
                this.timers.set(code, retry);
            }
            return;
        }
        if (this.stopped) return;
        this.broadcastRoom(updated);
        if (previousStatus !== updated.status) this.broadcastList();
    }

    destroy() {
        this.stopped = true;
        this.timers.forEach(clearTimeout);
        this.timers.clear();
    }
}
