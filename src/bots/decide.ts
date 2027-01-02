import type { BoardState } from '../games/board/board.types.js';
import type { BotCommand } from '../games/bot-moves.js';
import type { GomokuState } from '../games/gomoku/gomoku.types.js';
import type { tableView } from '../games/table/table.js';
import { playChess } from './chess.js';
import { PASS, playGo, survival } from './go.js';
import { playGomoku } from './gomoku.js';
import { playJanggi } from './janggi.js';
import type { Level } from './level.js';
import { playMahjong } from './mahjong.js';
import { playMighty } from './mighty.js';
import { playOthello } from './othello.js';
import { playQuoridor } from './quoridor.js';
import { playSkullking } from './skullking.js';
import { playTichu } from './tichu.js';
import { playYacht, prepareYacht } from './yacht.js';
import { playYutnori } from './yutnori.js';

/** A decision for one bot. The table is exactly what a person in its seat would see. */
export interface Question {
    id: string;
    level: Level;
    /** How long the bot may think, in milliseconds. */
    ms: number;
    gomoku?: GomokuState;
    board?: BoardState;
    table?: ReturnType<typeof tableView>;
}

/** What has to be worked out before a decision. Only yacht needs this, once. */
export async function prepare({ table, level }: Question) {
    if (table?.type !== 'yacht') return;
    const ready = prepareYacht(level);
    // The first throw needs no thought, so the plan can be made meanwhile.
    if ((table.view as { dice: number[] }).dice.length) await ready;
    else ready.catch(() => {});
}

/** The command a bot wants to send. Nothing means that the worker should choose. */
export function decide({ id, level, ms, gomoku, board, table }: Question): BotCommand | null {
    if (gomoku) return gomokuCommand(gomoku, id, level, ms);
    if (board) return { operation: 'boardMove', data: { id: board.id, moveNumber: board.moves.length, ...boardCommand(board, id, level, ms) } };
    const action = table && tableAction(table, table.players.indexOf(id), id, level, ms);
    return action ? { operation: 'tableAction', data: { id: table.id, step: table.step, action } } : null;
}

function gomokuCommand(g: GomokuState, id: string, level: Level, ms: number): BotCommand {
    const base = { id: g.id, moveNumber: g.moves.length };
    // Whatever a person asks for, a bot agrees at once, on every level and in every position.
    if (g.undoRequest) return { operation: 'gomokuUndo', data: { ...base, action: 'accept' } };
    if (g.drawRequest) return { operation: 'gomokuDraw', data: { ...base, action: 'accept', requestId: g.drawRequest.id } };
    return { operation: 'gomokuMove', data: { ...base, ...playGomoku(g, id, level, ms).move } };
}

function boardCommand(g: BoardState, id: string, level: Level, ms: number): object {
    // Horses towards the middle or the edge: all four formations are played by people.
    if (g.phase === 'setup') return { action: 'setup', formation: Math.floor(Math.random() * 4) };
    if (g.phase === 'scoring') return count(g, id, ms);
    // As in gomoku, a bot agrees to everything: a takeback, a draw, and in Go to stop here and count.
    if (g.undoRequest) return { action: 'undoAccept', requestId: g.undoRequest.requestId };
    if (g.drawRequest) return { action: 'drawAccept', requestId: g.drawRequest.requestId };
    switch (g.type) {
        case 'chess': return playChess(g, level, ms).move;
        case 'janggi': return playJanggi(g, id, level, ms).move;
        case 'othello': return playOthello(g, id, level, ms);
        case 'go': {
            const { to } = playGo(g, id, level, ms);
            return to === PASS ? { pass: true } : { to };
        }
    }
}

/** How often this bot had to mark the same chain again in one match. */
const disputes = new Map<string, number>();
/** Marks the dead stones, and agrees as soon as nothing is plainly wrong. Who insists on it has to play on. */
function count(g: BoardState, id: string, ms: number): object {
    const marked = new Set(g.deadStones), fresh = !marked.size && !g.scoringApproved?.length;
    const wrong = survival(g, id, Math.min(ms, 1200)).find(({ cells, life }) => marked.has(cells[0]) ? life > 0.5 : life < (fresh ? -0.3 : -0.6));
    if (!wrong) return { action: 'approve' };
    const key = `${id} ${g.startedAt} ${wrong.cells[0]}`, times = (disputes.get(key) ?? 0) + 1;
    if (disputes.size > 500) disputes.clear();
    disputes.set(key, times);
    return times <= 2 ? { action: 'dead', to: wrong.cells[0] } : { action: times === 3 ? 'resume' : 'approve' };
}

/** The workers own the shapes of these views; each bot names the part that it reads. */
function tableAction(t: NonNullable<Question['table']>, seat: number, id: string, level: Level, ms: number): object | null {
    const view = t.view as never, hand = t.hand as never, options = t.options as never, log = t.log as never, round = `${t.id} ${id}`;
    switch (t.type) {
        case 'yacht': return playYacht(view, seat, level);
        case 'quoridor': return playQuoridor(view, seat, level, ms);
        case 'yutnori': return playYutnori(view, seat, t.stage, options, level, ms);
        case 'skullking': return playSkullking(view, hand, seat, t.stage, round, log, t.options.expansion === true, level, ms);
        case 'mighty': return playMighty(view, hand, seat, t.stage, round, log, level, ms);
        case 'tichu': return playTichu(view, hand, seat, t.stage, round, log, level, ms);
        case 'mahjong': return playMahjong(view, hand, seat, t.stage, t.scores, t.options, round, log, level, ms);
        default: return null;
    }
}
