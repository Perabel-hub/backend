import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { MongooseModule } from "@nestjs/mongoose";
import { AuthModule } from "./auth/auth.module.js";
import { validateEnvironment } from "./config/environment.js";
import { PetrisModule } from "./petris/petris.module.js";
import { RoomsModule } from "./rooms/rooms.module.js";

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
    RoomsModule,
    PetrisModule,
  ],
  controllers: [],
})
export class AppModule {}
