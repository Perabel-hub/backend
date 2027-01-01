import { minPlayers } from '../games/catalog.js';
import { readGameOptions } from '../games/game-options.js';
import { syncSeats } from './room-seats.js';
import type { GameRoom } from './room.types.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export type InitialSettings = {
    gameOptions?: unknown;
    password?: unknown;
    boardSize?: unknown;
    goHandicap?: unknown;
    goKomi?: unknown;
    goTurnSeconds?: unknown;
    boardTurnSeconds?: unknown;
    gomokuTurnSeconds?: unknown;
    gomokuAllowUndo?: unknown;
    gomokuForbidDoubleThree?: unknown;
};

export const defaultBoardSize = (gameType: GameRoom['gameType']) => gameType === 'go' ? 19 : 15;

export class RoomSettings {
    private readonly passwords = new Map<string, {
        salt: string;
        hash: Buffer;
        value: string;
    }>();

    private password(value: unknown) {
        if (typeof value !== 'string' || value.length > 32)
            throw new Error('비밀번호는 최대 32자로 입력해 주세요.');
        if (!value)
            return null;
        const salt = randomBytes(16).toString('hex');
        return { salt, hash: scryptSync(value, salt, 32), value };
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

    private goSettings(settings: InitialSettings, room?: GameRoom) {
        const goHandicap = settings.goHandicap === undefined ? room?.goHandicap ?? 0 : settings.goHandicap;
        const goKomi = settings.goKomi === undefined ? room?.goKomi ?? 6.5 : settings.goKomi;
        if (typeof goHandicap !== 'number' || ![0,2,3,4,5,6,7,8,9].includes(goHandicap)) throw new Error('접바둑은 없음 또는 2~9점으로 선택해 주세요.');
        if (typeof goKomi !== 'number' || !Number.isFinite(goKomi) || goKomi < 0 || goKomi > 15 || !Number.isInteger(goKomi * 2)) throw new Error('덤은 0~15집, 0.5집 단위로 설정해 주세요.');
        return { goHandicap, goKomi, goTurnSeconds: this.checkTurnSeconds(settings.goTurnSeconds === undefined ? room?.goTurnSeconds ?? 0 : settings.goTurnSeconds) };
    }

    initialize(roomCode: string, gameType: GameRoom['gameType'], settings: InitialSettings) {
        const password = this.password(settings.password ?? '');
        const boardSize = this.checkSize(settings.boardSize ?? defaultBoardSize(gameType));
        if (gameType === 'go' && boardSize === 15) throw new Error('바둑판은 9, 13, 19줄만 지원해요.');
        const turnSeconds = this.checkTurnSeconds(settings.gomokuTurnSeconds ?? 60);
        const forbidDoubleThree = settings.gomokuForbidDoubleThree === undefined ? true : settings.gomokuForbidDoubleThree;
        if (typeof forbidDoubleThree !== 'boolean')
            throw new Error('3·3 금수 설정을 확인해 주세요.');
        const allowUndo = this.checkAllowUndo(settings.gomokuAllowUndo ?? false);
        const go = this.goSettings(settings);
        const gameOptions = readGameOptions(gameType, settings.gameOptions ?? {});
        if (password)
            this.passwords.set(roomCode, password);
        return {
            ...go,
            gameOptions,
            boardTurnSeconds: this.checkTurnSeconds(settings.boardTurnSeconds ?? 60),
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
            gameOptions?: unknown;
            name?: unknown;
            maxPlayers?: unknown;
            password?: unknown;
            boardSize?: unknown;
            goHandicap?: unknown;
            goKomi?: unknown;
            goTurnSeconds?: unknown;
            boardTurnSeconds?: unknown;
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
        if (Number(settings.maxPlayers) < minPlayers(room.gameType))
            throw new Error(`이 게임은 정원이 ${minPlayers(room.gameType)}명 이상이어야 해요.`);
        const gameOptions = readGameOptions(room.gameType, settings.gameOptions ?? {}, room.gameOptions);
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
        const go = this.goSettings(settings, room);
        if (room.gameType === 'go' && settings.boardSize !== undefined && size === 15) throw new Error('바둑판은 9, 13, 19줄만 지원해요.');
        const boardTurnSeconds = this.checkTurnSeconds(settings.boardTurnSeconds === undefined ? room.boardTurnSeconds ?? 60 : settings.boardTurnSeconds);
        Object.assign(room, go, { boardTurnSeconds, gameOptions });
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
        syncSeats(room);
        room.readyPlayerIds = room.readyPlayerIds.filter(id => room.players.includes(id));
        return room;
    }

    restore(room: GameRoom, value: string) {
        if (!!value !== !!room.hasPassword) throw Error('inconsistent private room');
        const record = this.password(value);
        if (record) this.passwords.set(room.roomCode, record);
    }

    reveal(roomCode: string) {
        return this.passwords.get(roomCode)?.value ?? '';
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
