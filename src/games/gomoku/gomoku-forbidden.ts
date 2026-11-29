const directions = [[1, 0], [0, 1], [1, 1], [1, -1]] as const;
/** Both colors use the room's no-double-three rule; other Renju fouls are not enabled. */
export function isGomokuDoubleThree(board: readonly number[], size: number, x: number, y: number, stone: 1 | 2): boolean {
    const cells = [...board];
    const origin = y * size + x;
    if (cells[origin])
        return false;
    cells[origin] = stone;
    const memo = new Map<string, boolean>();
    const at = (col: number, row: number) => col < 0 || row < 0 || col >= size || row >= size ? -1 : cells[row * size + col];
    function wins(col: number, row: number) {
        return directions.some(([dx, dy]) => {
            let count = 1;
            for (const sign of [-1, 1]) {
                for (let step = 1; at(col + dx * step * sign, row + dy * step * sign) === stone; step++)
                    count++;
            }
            return count >= 5;
        });
    }
    function forbidden(col: number, row: number): boolean {
        // Completing five takes priority over a double-three.
        if (wins(col, row))
            return false;
        const key = `${col},${row}:${cells.join('')}`;
        const cached = memo.get(key);
        if (cached !== undefined)
            return cached;
        let threes = 0;
        for (const [dx, dy] of directions) {
            let openThree = false;
            // A real open three can become four consecutive stones with two free ends.
            for (let start = -3; start <= 0 && !openThree; start++) {
                if (at(col + (start - 1) * dx, row + (start - 1) * dy) !== 0 ||
                    at(col + (start + 4) * dx, row + (start + 4) * dy) !== 0)
                    continue;
                let own = 0;
                let empty: number | null = null;
                for (let offset = start; offset < start + 4; offset++) {
                    const value = at(col + offset * dx, row + offset * dy);
                    if (value === stone)
                        own++;
                    else if (value === 0)
                        empty = offset;
                }
                if (own !== 3 || empty === null)
                    continue;
                const gapX = col + empty * dx, gapY = row + empty * dy;
                if (at(gapX, gapY) !== 0)
                    continue;
                const gap = gapY * size + gapX;
                cells[gap] = stone;
                // A three whose only extension is itself a forbidden double-three is false.
                openThree = !wins(gapX, gapY) && !forbidden(gapX, gapY);
                cells[gap] = 0;
            }
            if (openThree && ++threes >= 2) {
                memo.set(key, true);
                return true;
            }
        }
        memo.set(key, false);
        return false;
    }
    return forbidden(x, y);
}
