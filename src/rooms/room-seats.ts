import { maxPlayers } from '../games/catalog.js';
import type { GameRoom } from './room.types.js';

export const capacity = (room: GameRoom) => Math.min(maxPlayers(room.gameType), room.maxPlayer);

// Keep vacancies explicit: a lone white player must remain in seat 2.
export function syncSeats(room: GameRoom) {
    const size = capacity(room);
    const seats = Array.from({ length: size }, (_, i) => {
        const id = room.gomokuSeats?.[i];
        return id && room.players.includes(id) ? id : null;
    });
    for (const id of room.players) {
        if (seats.includes(id)) continue;
        const free = seats.indexOf(null);
        // The room or the game got smaller: the last players watch instead.
        if (free < 0) room.spectatorIds.push(id);
        else seats[free] = id;
    }
    room.gomokuSeats = seats;
    room.players = seats.filter((id): id is string => id !== null);
}
