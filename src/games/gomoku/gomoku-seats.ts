import type { GameRoom } from '../../rooms/room.types.js';
// Keep vacancies explicit: a lone white player must remain in seat 2.
export function syncGomokuSeats(room: GameRoom) {
    if (room.gameType !== 'gomoku') {
        delete room.gomokuSeats;
        return;
    }
    const seats: [
        string | null,
        string | null
    ] = room.gomokuSeats
        ? [...room.gomokuSeats]
        : [null, null];
    for (let i = 0; i < 2; i++)
        if (seats[i] && !room.players.includes(seats[i]!))
            seats[i] = null;
    for (const id of room.players)
        if (!seats.includes(id))
            seats[seats.indexOf(null)] = id;
    room.gomokuSeats = seats;
    room.players = seats.filter((id): id is string => id !== null);
}
