// A five-cell segment is still achievable if it contains stones of at most one color.
// Once every segment contains both colors, no future placements can create five in a row.
export function hasPossibleFive(board: readonly number[], size: number): boolean {
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const endX = x + 4 * dx, endY = y + 4 * dy;
        if (endX < 0 || endX >= size || endY < 0 || endY >= size) continue;
        let black = false, white = false;
        for (let step = 0; step < 5; step++) {
          const stone = board[(y + step * dy) * size + x + step * dx];
          if (stone === 1) black = true;
          else if (stone === 2) white = true;
          if (black && white) break;
        }
        if (!black || !white) return true;
      }
    }
  }
  return false;
}
