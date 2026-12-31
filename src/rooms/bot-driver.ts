import { botCommands, waitingBots } from '../games/bot-moves.js';
import { isBot } from './bots.js';
import type { GameRoom } from './room.types.js';
import type { RoomsService } from './rooms.service.js';

/** Long enough to follow a turn. Where many answer at once, nobody watches a single one. */
const TURN_MS = 1000, TOGETHER_MS = 400, RETRY_MS = 2000;
/** The worker may refuse a move that is only forbidden by a rule of its own, such as a double three. */
const ATTEMPTS = 5;

/** Plays for the test bots. Everything goes through the same commands as the moves of people. */
export class BotDriver {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly busy = new Set<string>();
    private stopped = false;

    constructor(
        private readonly rooms: RoomsService,
        private readonly broadcastRoom: (room: GameRoom) => void,
        private readonly pace = 1,
    ) {}

    cancel(code: string) {
        clearTimeout(this.timers.get(code));
        this.timers.delete(code);
    }

    /** Called after every change of a room. A move that is already planned keeps its moment. */
    schedule(room: GameRoom, delay?: number) {
        const code = room.roomCode;
        if (this.stopped || this.busy.has(code) || this.timers.has(code) || !this.canPlay(room)) return;
        const waiting = waitingBots(room, isBot);
        if (!waiting.length) return;
        const together = (room.tableGame?.turnIds.length ?? 1) > 1;
        const timer = setTimeout(() => void this.play(room), (delay ?? (together ? TOGETHER_MS : TURN_MS)) * this.pace);
        timer.unref();
        this.timers.set(code, timer);
    }

    private canPlay(room: GameRoom) {
        return !room.loading && !Object.keys(room.disconnected ?? {}).length;
    }

    private async play(room: GameRoom) {
        const code = room.roomCode;
        this.timers.delete(code);
        // Something may have changed since the move was planned.
        const id = this.rooms.findOne(code) === room && this.canPlay(room) ? waitingBots(room, isBot)[0] : undefined;
        if (!id) return;
        this.busy.add(code);
        let played = false;
        try {
            played = await this.move(room, id);
        } finally {
            this.busy.delete(code);
        }
        if (this.stopped || this.rooms.findOne(code) !== room) return;
        if (played) this.broadcastRoom(room);
        else this.schedule(room, RETRY_MS);
    }

    private async move(room: GameRoom, id: string) {
        for (const { operation, data } of botCommands(room, id).slice(0, ATTEMPTS)) {
            try {
                await this.rooms.gameCommand(room.roomCode, id, operation, data);
                return true;
            } catch {
                // Perhaps somebody else was faster, or the game is over.
                if (this.rooms.findOne(room.roomCode) !== room || !waitingBots(room, isBot).includes(id)) return false;
            }
        }
        if (!room.tableGame) return false;
        try {
            await this.rooms.playForBot(room.roomCode, id);
            return true;
        } catch {
            return false;
        }
    }

    destroy() {
        this.stopped = true;
        this.timers.forEach(clearTimeout);
        this.timers.clear();
    }
}
