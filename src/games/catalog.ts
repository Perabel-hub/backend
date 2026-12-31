export const BOARD_GAMES = ['go', 'janggi', 'chess', 'othello'] as const;
/** Games on the shared table frame: several seats, hidden hands or simultaneous choices. */
export const TABLE_GAMES = ['yacht', 'skullking', 'tichu', 'mahjong', 'yutnori', 'mighty', 'dixit', 'quoridor'] as const;
export const GAME_TYPES = ['gomoku', ...BOARD_GAMES, ...TABLE_GAMES] as const;
export type GameType = typeof GAME_TYPES[number];
export type BoardGameType = typeof BOARD_GAMES[number];
export type TableGameType = typeof TABLE_GAMES[number];

const includes = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value);
export const isGameType = (value: unknown): value is GameType => includes(GAME_TYPES, value);
/** Games that are put away for now. Their code and workers stay; take a game off this list to offer it again. */
export const PUT_AWAY_GAMES: readonly GameType[] = ['dixit'];
export const OFFERED_GAMES: readonly GameType[] = GAME_TYPES.filter(type => !PUT_AWAY_GAMES.includes(type));
/** Games a room can be made for. */
export const isOfferedGame = (value: unknown): value is GameType => includes(OFFERED_GAMES, value);
export const isBoardGame = (value: unknown): value is BoardGameType => includes(BOARD_GAMES, value);
export const isTableGame = (value: unknown): value is TableGameType => includes(TABLE_GAMES, value);

const TABLE_COUNTS: Record<TableGameType, readonly number[]> = {
    yacht: [2, 3, 4, 5, 6],
    skullking: [3, 4, 5, 6, 7, 8],
    tichu: [4],
    mahjong: [4],
    yutnori: [2, 3, 4],
    mighty: [5],
    dixit: [3, 4, 5, 6, 7, 8],
    quoridor: [2, 4],
};
const DUEL = [2] as const;

/** Numbers of players a game can start with. */
export const playerCounts = (type: GameType): readonly number[] => isTableGame(type) ? TABLE_COUNTS[type] : DUEL;
export const minPlayers = (type: GameType) => Math.min(...playerCounts(type));
export const maxPlayers = (type: GameType) => Math.max(...playerCounts(type));
