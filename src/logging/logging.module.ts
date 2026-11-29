import { Global, Module } from '@nestjs/common';
import { CommunicationLogger } from './communication-logger.service.js';
@Global()
@Module({ providers: [CommunicationLogger], exports: [CommunicationLogger] })
export class LoggingModule {
}
