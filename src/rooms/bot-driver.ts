import { Logger } from '@nestjs/common';
import type { Question } from '../bots/decide.js';
import { Thinker } from '../bots/thinker.js';
import { botCommands, waitingBots, type BotCommand } from '../games/bot-moves.js';
import { tableView } from '../games/table/table.js';
import { isBot, levelOf } from './bots.js';
import type { GameRoom } from './room.types.js';
import type { RoomsService } from './rooms.service.js';

/** Long enough to follow a turn, thinking included. Where many answer at once, nobody watches a single one. */
const TURN_MS = 1000, TOGETHER_MS = 400, RETRY_MS = 2000;
/** The worker may refuse a move that is only forbidden by a rule of its own, such as a double three. */
const ATTEMPTS = 5;
/** Most thinking time of the strongest level. The others need a fraction of it. */
const THINK_MS = 2500, GO_MS = 5000;

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref(); });
const together = (room: GameRoom) => (room.tableGame?.turnIds.length ?? 1) > 1 || room.boardGame?.phase === 'scoring';

/** Changes when a decision that is being made no longer fits. */
function moment(room: GameRoom) {
    const g = room.gomoku ?? room.boardGame;
    return room.tableGame ? `${room.tableGame.id} ${room.tableGame.step}`
        : g ? `${g.id} ${g.phase} ${g.moves.length} ${!!g.undoRequest} ${!!g.drawRequest}` : '';
}

/** Plays for the bots. Everything goes through the same commands as the moves of people. */
export class BotDriver {
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly busy = new Set<string>();
    private readonly thinker = new Thinker();
    private readonly logger = new Logger(BotDriver.name);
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
    schedule(room: GameRoom, delay = 0) {
        const code = room.roomCode;
        if (this.stopped || this.busy.has(code) || this.timers.has(code) || !this.canPlay(room) || !waitingBots(room, isBot).length) return;
        const timer = setTimeout(() => void this.play(room), delay * this.pace);
        timer.unref();
        this.timers.set(code, timer);
    }

    private canPlay(room: GameRoom) {
        return !room.loading && !Object.keys(room.disconnected ?? {}).length;
    }

    /** The first bot that has to act, unless the room is gone or stands still. */
    private next(room: GameRoom) {
        return !this.stopped && this.rooms.findOne(room.roomCode) === room && this.canPlay(room) ? waitingBots(room, isBot)[0] : undefined;
    }

    private async play(room: GameRoom) {
        const code = room.roomCode;
        this.timers.delete(code);
        // Something may have changed since the move was planned.
        const id = this.next(room);
        if (!id) return;
        this.busy.add(code);
        let played = false, stale = false;
        try {
            const before = moment(room);
            const [command] = await Promise.all([this.think(room, id), pause((together(room) ? TOGETHER_MS : TURN_MS) * this.pace)]);
            stale = this.next(room) !== id || moment(room) !== before;
            played = !stale && await this.move(room, id, command);
        } finally {
            this.busy.delete(code);
        }
        if (this.stopped || this.rooms.findOne(code) !== room) return;
        if (played) this.broadcastRoom(room);
        else this.schedule(room, stale ? 0 : RETRY_MS);
    }

    private async think(room: GameRoom, id: string) {
        const level = levelOf(room, id), { gomoku, boardGame: board, tableGame } = room;
        const endsAt = (gomoku ?? board ?? tableGame)?.endsAt, left = endsAt ? endsAt - Date.now() : Infinity;
        // Bots that answer together share the time.
        const most = (board?.type === 'go' ? GO_MS : THINK_MS) / (tableGame ? waitingBots(room, isBot).length : 1) * Math.min(1, this.pace);
        const question: Question = {
            id, level, ms: Math.max(20, Math.min(most, left * 0.3)),
            ...(tableGame ? { table: tableView(tableGame, id) } : gomoku ? { gomoku } : board ? { board } : {}),
        };
        // Better a simple move than a lost turn.
        return Promise.race([
            this.thinker.think(question).catch((error: Error) => { if (!this.stopped) this.logger.warn(`${room.gameType}: ${error.message}`); return null; }),
            ...(endsAt ? [pause(Math.min(60_000, Math.max(0, left * 0.8 - 500))).then(() => null)] : []),
        ]);
    }

    private async move(room: GameRoom, id: string, command: BotCommand | null) {
        for (const { operation, data } of [...(command ? [command] : []), ...botCommands(room, id)].slice(0, ATTEMPTS)) {
            try {
                await this.rooms.gameCommand(room.roomCode, id, operation, data);
                return true;
            } catch {
                // Perhaps somebody else was faster, or the game is over.
                if (this.next(room) !== id) return false;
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
        this.thinker.destroy();
    }
}
