import type { GameRoom } from './room.types.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export type InitialSettings = {
    password?: unknown;
    boardSize?: unknown;
    gomokuTurnSeconds?: unknown;
    gomokuAllowUndo?: unknown;
    gomokuForbidDoubleThree?: unknown;
};

export class RoomSettings {
    private readonly passwords = new Map<string, {
        salt: string;
        hash: Buffer;
    }>();

    private password(value: unknown) {
        if (typeof value !== 'string' || value.length > 32)
            throw new Error('비밀번호는 최대 32자로 입력해 주세요.');
        if (!value)
            return null;
        const salt = randomBytes(16).toString('hex');
        return { salt, hash: scryptSync(value, salt, 32) };
    }
    private checkSize(value: unknown) {
        if (![9, 13, 15, 19].includes(Number(value)) || typeof value !== 'number')
            throw new Error('판 크기는 9, 13, 15, 19 중에서 선택해 주세요.');
        return value as number;
    }
    private checkTurnSeconds(value: unknown) {
        if (!Number.isInteger(value) ||
            (value !== 0 && (Number(value) < 15 || Number(value) > 180)))
            throw new Error('착수 시간은 15~180초 또는 무제한으로 설정해 주세요.');
        return value as number;
    }
    private checkAllowUndo(value: unknown) {
        if (typeof value !== 'boolean')
            throw new Error('무르기 허용 여부를 확인해 주세요.');
        return value;
    }

    initialize(roomCode: string, gameType: GameRoom['gameType'], settings: InitialSettings) {
        const password = this.password(settings.password ?? '');
        const boardSize = this.checkSize(settings.boardSize ?? (gameType === 'go' ? 19 : 15));
        const turnSeconds = this.checkTurnSeconds(settings.gomokuTurnSeconds ?? 60);
        const forbidDoubleThree = settings.gomokuForbidDoubleThree === undefined ? true : settings.gomokuForbidDoubleThree;
        if (typeof forbidDoubleThree !== 'boolean')
            throw new Error('3·3 금수 설정을 확인해 주세요.');
        const allowUndo = this.checkAllowUndo(settings.gomokuAllowUndo ?? false);
        if (password)
            this.passwords.set(roomCode, password);
        return {
            gomokuAllowUndo: allowUndo,
            gomokuForbidDoubleThree: forbidDoubleThree,
            gomokuTurnSeconds: turnSeconds,
            boardSize,
            hasPassword: !!password,
        };
    }

    configure(room: GameRoom, actor: string, value: unknown) {
        const { roomCode } = room;
        const settings = value as {
            name?: unknown;
            maxPlayers?: unknown;
            password?: unknown;
            boardSize?: unknown;
            gomokuTurnSeconds?: unknown;
            gomokuAllowUndo?: unknown;
            gomokuForbidDoubleThree?: unknown;
        };
        if (room.hostId !== actor || room.status !== 'watting')
            throw new Error('대기방의 방장만 방 설정을 바꿀 수 있어요.');
        if (!settings ||
            typeof settings.name !== 'string' ||
            !settings.name.trim() ||
            settings.name.trim().length > 20 ||
            !Number.isInteger(settings.maxPlayers) ||
            Number(settings.maxPlayers) < 2 ||
            Number(settings.maxPlayers) > 16)
            throw new Error('방 이름 1~20자, 정원 2~16명으로 설정해 주세요.');
        const password = settings.password === undefined
            ? undefined
            : this.password(settings.password);
        const size = settings.boardSize === undefined
            ? (room.boardSize ?? 15)
            : this.checkSize(settings.boardSize);
        const turnSeconds = this.checkTurnSeconds(settings.gomokuTurnSeconds === undefined
            ? (room.gomokuTurnSeconds ?? 60)
            : settings.gomokuTurnSeconds);
        const allowUndo = settings.gomokuAllowUndo === undefined
            ? (room.gomokuAllowUndo ?? false)
            : this.checkAllowUndo(settings.gomokuAllowUndo);
        const forbidDoubleThree = settings.gomokuForbidDoubleThree === undefined
            ? room.gomokuForbidDoubleThree ?? true : settings.gomokuForbidDoubleThree;
        if (typeof forbidDoubleThree !== 'boolean')
            throw new Error('3·3 금수 설정을 확인해 주세요.');
        if (password !== undefined) {
            if (password)
                this.passwords.set(roomCode, password);
            else
                this.passwords.delete(roomCode);
            room.hasPassword = !!password;
        }
        room.gomokuTurnSeconds = turnSeconds;
        room.gomokuAllowUndo = allowUndo;
        room.gomokuForbidDoubleThree = forbidDoubleThree;
        room.boardSize = size;
        room.name = settings.name.trim();
        room.maxPlayer = Number(settings.maxPlayers);
        return room;
    }

    verify(roomCode: string, password: unknown) {
        const protectedRoom = this.passwords.get(roomCode);
        if (protectedRoom &&
            (typeof password !== 'string' ||
                password.length > 32 ||
                !timingSafeEqual(scryptSync(password, protectedRoom.salt, 32), protectedRoom.hash)))
            throw new Error('방 비밀번호를 확인해 주세요.');
    }

    remove(roomCode: string) {
        this.passwords.delete(roomCode);
    }
}
