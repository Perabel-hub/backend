import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { AuthModule } from "./auth/auth.module.js";
import { validateEnvironment } from "./config/environment.js";
import { RoomsModule } from "./rooms/rooms.module.js";
import { TossModule } from "./toss/toss.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>("MONGODB_URI"),
        dbName: config.getOrThrow<string>("MONGODB_DB_NAME"),
        serverSelectionTimeoutMS: 5000,
        retryAttempts: 1,
        autoIndex: true,
      }),
    }),
    AuthModule,
    TossModule,
    RoomsModule,
  ],
  controllers: [],
})
export class AppModule {}
