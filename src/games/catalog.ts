// BEGIN GENERATED GAME CATALOG
export const BOARD_GAMES = ["go","janggi","chess","othello"] as const;
export const TABLE_GAMES = ["yacht","skullking","tichu","mahjong","yutnori","mighty","quoridor"] as const;
export const PLAYER_COUNTS = {
  "gomoku": [
    2
  ],
  "go": [
    2
  ],
  "janggi": [
    2
  ],
  "chess": [
    2
  ],
  "othello": [
    2
  ],
  "yacht": [
    1,
    2,
    3,
    4,
    5,
    6
  ],
  "skullking": [
    3,
    4,
    5,
    6,
    7,
    8
  ],
  "tichu": [
    4
  ],
  "mahjong": [
    4
  ],
  "yutnori": [
    2,
    3,
    4
  ],
  "mighty": [
    5
  ],
  "quoridor": [
    2,
    4
  ]
} as const;
// END GENERATED GAME CATALOG
export const GAME_TYPES = ['gomoku', ...BOARD_GAMES, ...TABLE_GAMES] as const;
export type GameType = typeof GAME_TYPES[number];
export type BoardGameType = typeof BOARD_GAMES[number];
export type TableGameType = typeof TABLE_GAMES[number];

const includes = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value);
export const isGameType = (value: unknown): value is GameType => includes(GAME_TYPES, value);
export const isBoardGame = (value: unknown): value is BoardGameType => includes(BOARD_GAMES, value);
export const isTableGame = (value: unknown): value is TableGameType => includes(TABLE_GAMES, value);



/** Numbers of players a game can start with. */
export const playerCounts = (type: GameType): readonly number[] => PLAYER_COUNTS[type];
export const minPlayers = (type: GameType) => Math.min(...playerCounts(type));
export const maxPlayers = (type: GameType) => Math.max(...playerCounts(type));
