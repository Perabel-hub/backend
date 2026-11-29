// Lexicographic score: category followed by kickers. Aces are high except A2345.
export function scoreFive(cards: number[]) {
    const ranks = cards.map((c) => (c % 13) + 2).sort((a, b) => b - a), unique = [...new Set(ranks)];
    const flush = cards.every((c) => Math.floor(c / 13) === Math.floor(cards[0] / 13));
    const straight = unique.length === 5 &&
        (unique[0] - unique[4] === 4
            ? unique[0]
            : unique.join(',') === '14,5,4,3,2'
                ? 5
                : 0);
    const groups = [...new Set(ranks)]
        .map((r) => [ranks.filter((v) => v === r).length, r])
        .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    const values = groups.map((g) => g[1]);
    const vector = flush && straight
        ? [8, straight]
        : groups[0][0] === 4
            ? [7, ...values]
            : groups[0][0] === 3 && groups[1][0] === 2
                ? [6, ...values]
                : flush
                    ? [5, ...ranks]
                    : straight
                        ? [4, straight]
                        : groups[0][0] === 3
                            ? [3, ...values]
                            : groups[0][0] === 2 && groups[1][0] === 2
                                ? [2, ...values]
                                : groups[0][0] === 2
                                    ? [1, ...values]
                                    : [0, ...ranks];
    return [...vector, ...Array(6 - vector.length).fill(0)].reduce((n, v) => n * 15 + v, 0);
}
export function bestHand(cards: number[]) {
    let best = 0;
    for (let a = 0; a < cards.length - 4; a++)
        for (let b = a + 1; b < cards.length - 3; b++)
            for (let c = b + 1; c < cards.length - 2; c++)
                for (let d = c + 1; d < cards.length - 1; d++)
                    for (let e = d + 1; e < cards.length; e++)
                        best = Math.max(best, scoreFive([cards[a], cards[b], cards[c], cards[d], cards[e]]));
    return best;
}
