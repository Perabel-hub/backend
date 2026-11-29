export const GAME_TYPES = ['gomoku', 'chess', 'janggi', 'go', 'othello', 'poker'] as const;
export type GameType = typeof GAME_TYPES[number];
export type BoardGameType = 'chess' | 'janggi' | 'go' | 'othello';
export function isGameType(value: unknown): value is GameType {
    return typeof value === 'string' && (GAME_TYPES as readonly string[]).includes(value);
}
export function isBoardGame(value: unknown): value is BoardGameType {
    return ['chess', 'janggi', 'go', 'othello'].includes(String(value));
}
