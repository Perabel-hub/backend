import { minPlayers, playerCounts } from '../games/catalog.js';
import { isLevel, type Level } from '../bots/level.js';
import { nextSnowflakeId } from '../ids/snowflake.js';
import { isSeat } from './room-members.js';
import { capacity, syncSeats } from './room-seats.js';
import type { GameRoom } from './room.types.js';

/** Socket ids never contain a colon, so a client cannot pass for a bot. The frontend knows this prefix too. */
const PREFIX = 'bot:';
export const isBot = (id: string) => id.startsWith(PREFIX);
export const isHuman = (id: string) => !isBot(id);

const NAMES: Record<Level, string> = { easy: '초급 봇', medium: '중급 봇', hard: '고급 봇' };
/** Rooms from before the levels hold bots without one. */
export const levelOf = (room: GameRoom, id: string): Level => room.memberProfiles?.[id]?.bot ?? 'medium';

/** Adds one bot, to the chosen empty seat if there is one, or enough of them for the largest number of players this room can start with. */
export function addBots(room: GameRoom, actor: string, fill: boolean, seat?: unknown, level: unknown = 'medium') {
    if (room.hostId !== actor || room.status !== 'watting')
        throw new Error('대기방의 방장만 봇을 추가할 수 있어요.');
    if (!isLevel(level)) throw new Error('봇의 난이도를 선택해 주세요.');
    const seats = capacity(room), taken = room.players.length;
    const target = fill ? Math.max(minPlayers(room.gameType), ...playerCounts(room.gameType).filter(n => n <= seats)) : taken + 1;
    if (taken >= target || target > seats)
        throw new Error('참가 자리가 가득 찼어요.');
    if (room.spectatorIds.length + target > room.maxPlayer)
        throw new Error('방이 가득 찼어요.');
    if (!fill && seat !== undefined) {
        syncSeats(room);
        if (!isSeat(room, seat) || room.gomokuSeats![seat - 1])
            throw new Error('봇을 앉힐 빈자리를 선택해 주세요.');
    }
    room.memberProfiles ??= {};
    while (room.players.length < target) {
        const names = room.players.filter(isBot).map(id => room.memberProfiles![id]?.name);
        let number = 1;
        while (names.includes(`${NAMES[level]} ${number}`)) number++;
        const id = PREFIX + nextSnowflakeId();
        room.players.push(id);
        if (!fill && isSeat(room, seat)) room.gomokuSeats![seat - 1] = id;
        room.memberProfiles[id] = { name: `${NAMES[level]} ${number}`, photo: '', bot: level };
    }
    syncSeats(room);
    return room;
}

/** A bot only exists to play: one without a seat is gone. */
export function dropIdleBots(room: GameRoom) {
    for (const id of room.spectatorIds.filter(isBot)) delete room.memberProfiles?.[id];
    room.spectatorIds = room.spectatorIds.filter(isHuman);
    return room;
}

/** A bot is chosen for a game, so a new game starts without any. */
export function removeBots(room: GameRoom) {
    for (const id of [...room.players, ...room.spectatorIds].filter(isBot)) delete room.memberProfiles?.[id];
    room.players = room.players.filter(isHuman);
    return dropIdleBots(room);
}
