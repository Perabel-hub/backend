export const LEVELS = ['easy', 'medium', 'hard'] as const;
export type Level = typeof LEVELS[number];
export const isLevel = (value: unknown): value is Level => LEVELS.includes(value as Level);

/**
 * How a person misjudges: each option is seen a little better or worse than it is, by about `blur`.
 * Options that are clearly worse are therefore hardly ever taken, and close ones often.
 */
export function roughly<T>(options: readonly T[], value: (option: T) => number, blur: number): T {
    let best = options[0], top = -Infinity;
    for (const option of options) {
        const seen = value(option) + (blur ? gauss() * blur : 0);
        if (seen > top) { top = seen; best = option; }
    }
    return best;
}
export const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
export const chance = (share: number) => Math.random() < share;
export const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];
export function shuffle<T>(items: T[]) {
    for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
}
