import { BadRequestException, Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/auth.guard.js';
import { AdminGuard } from '../auth/admin.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { GAME_TYPES } from '../games/catalog.js';
import { activeGame } from './game-snapshot.js';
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

  @Post('maintenance')
  @Header('Cache-Control', 'no-store')
  async maintenance(@Body() body: { locked?: unknown }) {
    if (typeof body?.locked !== 'boolean') throw new BadRequestException('locked must be a boolean');
    return this.gateway.setMaintenance(body.locked);
  }

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  async overview() {
    const presence = this.gateway.presence();
    const members = await this.auth.adminAccounts(presence.users.map(user => user.userId));
    const directory = this.rooms.directory;
    const local = this.rooms.findAll();
    const foreign = directory?.list().filter(room => room.owner !== directory.slot) ?? [];
    const rooms = [...local, ...foreign].map(room => ({
      roomCode: room.roomCode, name: room.name, gameType: room.gameType, status: room.status,
      players: room.players.length, spectators: room.spectatorIds.length,
      capacity: room.maxPlayer, locked: !!room.hasPassword,
      disconnected: Object.keys(room.disconnected ?? {}).length,
      phase: activeGame(room)?.phase ?? null,
      startedAt: activeGame(room)?.startedAt ?? null,
    }));
    const memory = process.memoryUsage();
    return {
      generatedAt: Date.now(),
      maintenance: this.rooms.maintenance.snapshot(),
      metrics: {
        connections: presence.guests + presence.users.length, authenticatedUsers: presence.users.length,
        guestConnections: presence.guests, registeredUsers: members.registeredUsers,
        rooms: rooms.length, playingRooms: this.rooms.activeRooms().length + foreign.filter(room => room.active).length,
        players: rooms.reduce((sum, room) => sum + room.players, 0),
        spectators: rooms.reduce((sum, room) => sum + room.spectators, 0),
        disconnected: rooms.reduce((sum, room) => sum + room.disconnected, 0),
      },
      games: await Promise.all(GAME_TYPES.map(async gameType => ({
        worker: await this.transport.health?.(gameType),
        gameType, rooms: rooms.filter(room => room.gameType === gameType).length,
        players: rooms.filter(room => room.gameType === gameType).reduce((sum, room) => sum + room.players, 0),
      }))),
      release: directory ? { ...directory.routes(), mirrors: directory.mirror.health } : undefined,
      rooms,
      users: presence.users.slice(0, 200).map(user => ({ ...user, nickname: members.nicknames[user.userId] ?? '닉네임 미설정' })),
      system: { uptimeSeconds: Math.floor(process.uptime()), natsConnected: this.transport.isConnected(),
        memoryMb: Math.round(memory.rss / 1024 / 1024), heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024) },
    };
  }
}
