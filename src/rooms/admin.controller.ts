import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { AdminGuard } from '../auth/admin.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { GameTransport } from '../messaging/game-transport.js';
import { RoomsGateway } from './rooms.gateway.js';
import { RoomsService } from './rooms.service.js';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(AccessTokenGuard, AdminGuard)
export class AdminController {
  constructor(private readonly rooms: RoomsService, private readonly gateway: RoomsGateway,
    private readonly auth: AuthService, private readonly transport: GameTransport) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  async overview() {
    const presence = this.gateway.presence();
    const members = await this.auth.adminAccounts(presence.users.map(user => user.userId));
    const rooms = this.rooms.findAll().map(room => ({
      roomCode: room.roomCode, name: room.name, gameType: room.gameType, status: room.status,
      players: room.players.length, spectators: room.spectatorIds.length,
      capacity: room.maxPlayer, locked: !!room.hasPassword,
      disconnected: Object.keys(room.disconnected ?? {}).length,
      phase: room.gomoku?.phase ?? room.boardGame?.phase ?? room.poker?.phase ?? null,
    }));
    const memory = process.memoryUsage();
    return {
      generatedAt: Date.now(),
      metrics: {
        connections: presence.guests + presence.users.length, authenticatedUsers: presence.users.length,
        guestConnections: presence.guests, registeredUsers: members.registeredUsers,
        rooms: rooms.length, playingRooms: rooms.filter(room => room.status === 'playing' && room.phase !== 'finished').length,
        players: rooms.reduce((sum, room) => sum + room.players, 0),
        spectators: rooms.reduce((sum, room) => sum + room.spectators, 0),
        disconnected: rooms.reduce((sum, room) => sum + room.disconnected, 0),
      },
      games: ['gomoku', 'go', 'chess', 'janggi', 'othello', 'poker'].map(gameType => ({
        gameType, rooms: rooms.filter(room => room.gameType === gameType).length,
        players: rooms.filter(room => room.gameType === gameType).reduce((sum, room) => sum + room.players, 0),
      })),
      rooms,
      users: presence.users.slice(0, 200).map(user => ({ ...user, nickname: members.nicknames[user.userId] ?? '닉네임 미설정' })),
      system: { uptimeSeconds: Math.floor(process.uptime()), natsConnected: this.transport.isConnected(),
        memoryMb: Math.round(memory.rss / 1024 / 1024), heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024) },
    };
  }
}
