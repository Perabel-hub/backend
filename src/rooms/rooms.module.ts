import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LoggingModule } from '../logging/logging.module.js';
import { BackendTokenVerifier } from '../auth/backend-token-verifier.js';
import { RoomsService } from './rooms.service.js';
import { RoomsGateway } from './rooms.gateway.js';
import { GameTransport } from '../messaging/game-transport.js';
import { AdminController } from './admin.controller.js';
@Module({
    imports: [AuthModule, LoggingModule],
    providers: [RoomsService, RoomsGateway, GameTransport, BackendTokenVerifier],
    controllers: [AdminController],
})
export class RoomsModule {
}
