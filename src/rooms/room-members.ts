import type { GameRoom } from './room.types.js';
import { capacity, syncSeats } from './room-seats.js';
import { nextSnowflakeId } from '../ids/snowflake.js';

export function assertConnected(room: GameRoom, ids?: (string | null)[]) {
    if (Object.keys(room.disconnected ?? {}).some(id => !ids || ids.includes(id)))
        throw new Error('참가자의 재접속을 기다리고 있어요.');
}

export function assertLoaded(room: GameRoom) {
    if (room.loading) throw new Error('다른 참가자의 화면이 준비되기를 기다리고 있어요.');
}

export function updateMemberProfile(room: GameRoom, actor: string, value: unknown, trusted = false) {
    const profile = value as {
        name?: unknown;
        photo?: unknown;
    } | null;
    if (!profile ||
        typeof profile.name !== 'string' ||
        !profile.name.trim() ||
        profile.name.trim().length > 16 ||
        [...profile.name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        typeof profile.photo !== 'string' ||
        profile.photo.length > 120000 ||
        (!trusted && profile.photo !== '' &&
            !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(profile.photo)))
        throw new Error('표시 이름과 프로필 사진을 확인해 주세요.');
    room.memberProfiles ??= {};
    room.memberProfiles[actor] = {
        name: profile.name.trim(),
        photo: profile.photo,
    };
    return room;
}

export function chat(room: GameRoom, playerId: string, value: unknown, finished: boolean, clientMessageId?: unknown) {
    const { roomCode } = room;
    if (room.status !== 'watting' &&
        !(room.status === 'playing') &&
        !(finished && room.returnedIds?.includes(playerId)))
        throw new Error('대기방에서 대화할 수 있어요.');
    if (typeof value !== 'string')
        throw new Error('메시지를 입력해 주세요.');
    const text = value.trim();
    if (!text ||
        text.length > 200 ||
        [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
        throw new Error('메시지는 1~200자로 입력해 주세요.');
    if (clientMessageId !== undefined &&
        (typeof clientMessageId !== 'string' ||
            !/^[A-Za-z0-9_-]{1,80}$/.test(clientMessageId)))
        throw new Error('메시지 식별자를 확인해 주세요.');
    const existing = clientMessageId === undefined
        ? undefined
        : room.chat.find((message) => message.playerId === playerId && message.clientMessageId === clientMessageId);
    if (existing) {
        if (existing.text !== text)
            throw new Error('메시지 식별자가 중복되었습니다.');
        return { roomCode, message: existing };
    }
    const message = {
        id: nextSnowflakeId(),
        playerId,
        text,
        sentAt: Date.now(),
        ...(typeof clientMessageId === 'string' ? { clientMessageId } : {}),
    };
    room.chat.push(message);
    if (room.chat.length > 100)
        room.chat.shift();
    return { roomCode, message };
}

export function members(room: GameRoom) {
    return [...room.players, ...room.spectatorIds];
}

export const isSeat = (room: GameRoom, seat: unknown): seat is number =>
    Number.isInteger(seat) && Number(seat) >= 1 && Number(seat) <= capacity(room);

export function changeRole(room: GameRoom, actor: string, role: unknown, target: unknown = actor, seat?: unknown) {
    if (typeof target !== 'string' ||
        !members(room).includes(target) ||
        (target !== actor && room.hostId !== actor))
        throw new Error('방장만 다른 참가자의 역할을 변경할 수 있어요.');
    const playerId = target;
    if (room.status !== 'watting')
        throw new Error('역할은 대기방에서 변경할 수 있어요.');
    if (role !== 'player' && role !== 'spectator')
        throw new Error('잘못된 역할이에요.');
    if (seat !== undefined) {
        if (role !== 'player' || !isSeat(room, seat) || room.players.includes(playerId))
            throw new Error('참가할 빈자리를 선택해 주세요.');
        syncSeats(room);
        if (room.gomokuSeats![seat - 1])
            throw new Error('이미 다른 참가자가 선택한 자리예요.');
    }
    if (role === 'player' && !room.players.includes(playerId)) {
        if (room.players.length >= capacity(room))
            throw new Error('참가 자리가 가득 찼어요.');
        room.spectatorIds = room.spectatorIds.filter((id) => id !== playerId);
        room.players.push(playerId);
        if (isSeat(room, seat)) room.gomokuSeats![seat - 1] = playerId;
    }
    else if (role === 'spectator' && room.players.includes(playerId)) {
        room.players = room.players.filter((id) => id !== playerId);
        room.spectatorIds.push(playerId);
    }
    room.readyPlayerIds = room.readyPlayerIds.filter((id) => room.players.includes(id));
    syncSeats(room);
    return room;
}

export function changeSeat(room: GameRoom, actor: string, seat: unknown, target: unknown = actor) {
    if (room.status !== 'watting')
        throw new Error('대기방에서만 자리를 바꿀 수 있어요.');
    if (!isSeat(room, seat))
        throw new Error('바꿀 자리를 선택해 주세요.');
    if (typeof target !== 'string' ||
        !room.players.includes(target) ||
        (target !== actor && room.hostId !== actor))
        throw new Error('자신의 자리 또는 방장이 참가자 자리를 변경할 수 있어요.');
    syncSeats(room);
    const seats = room.gomokuSeats!;
    const from = seats.indexOf(target), to = seat - 1;
    assertConnected(room, [target, seats[to]]);
    if (from !== to && seats[to] && room.hostId !== actor)
        throw new Error('다른 참가자와 자리를 맞바꾸는 일은 방장만 할 수 있어요.');
    if (from !== to) {
        [seats[from], seats[to]] = [seats[to], seats[from]];
        room.players = seats.filter((id): id is string => id !== null);
        room.readyPlayerIds = [];
    }
    return room;
}

/** The host lets two members change places: two players their seats, or a player and a spectator their roles. */
export function swapMembers(room: GameRoom, actor: string, ids: unknown) {
    if (room.status !== 'watting')
        throw new Error('대기방에서만 자리를 바꿀 수 있어요.');
    const [first, second] = Array.isArray(ids) && ids.length === 2 ? ids as unknown[] : [];
    if (room.hostId !== actor || typeof first !== 'string' || typeof second !== 'string' || first === second ||
        !members(room).includes(first) || !members(room).includes(second))
        throw new Error('방장만 두 사람의 자리를 맞바꿀 수 있어요.');
    syncSeats(room);
    const other = (id: string) => id === first ? second : id === second ? first : id;
    room.gomokuSeats = room.gomokuSeats!.map(id => id && other(id));
    room.players = room.gomokuSeats.filter((id): id is string => id !== null);
    room.spectatorIds = room.spectatorIds.map(other);
    room.readyPlayerIds = [];
    return room;
}
