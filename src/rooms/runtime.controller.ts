import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Connection } from 'mongoose';
import { GameTransport } from '../messaging/game-transport.js';
import { RoomsGateway } from './rooms.gateway.js';
import { RoomsService } from './rooms.service.js';

@ApiExcludeController()
@Controller('_perabel')
export class RuntimeController {
    constructor(
        private readonly gateway: RoomsGateway,
        private readonly rooms: RoomsService,
        private readonly transport: GameTransport,
        @InjectConnection() private readonly db: Connection,
    ) {}

    @Get('runtime')
    status() {
        if (!this.transport.isConnected() || this.db.readyState !== 1 || !this.gateway.server?.engine)
            throw new ServiceUnavailableException();
        const rooms = this.rooms.findAll().length;
        const summaries = this.rooms.directory?.list();
        return {
            protocol: this.rooms.directory ? 2 : 1,
            totalRooms: summaries?.length,
            totalPlaying: summaries?.filter(room => room.active).length,
            rooms, playing: this.rooms.activeRooms().length,
            mode: this.rooms.maintenance.snapshot().mode,
            idle: rooms === 0 && this.gateway.server.engine.clientsCount === 0,
        };
    }
}
