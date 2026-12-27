import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";
import { MongooseModule } from "@nestjs/mongoose";
import { ThrottlerModule } from "@nestjs/throttler";
import { User, UserSchema } from "#src/users/user.schema.js";
import { AccessTokenGuard } from "./auth.guard.js";
import { AdminGuard } from "./admin.guard.js";
import { SessionThrottlerGuard } from "./session-throttler.guard.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { AccessToken, AccessTokenSchema } from "./access-token.schema.js";
import { AuthSession, AuthSessionSchema } from "./auth-session.schema.js";
import { ACCESS_TOKEN_TTL_SECONDS, JWT_AUDIENCE, JWT_ISSUER } from "#src/constants.js";

import { ProfileStorage } from "./profile-storage.js";
import { ProfileImageController } from "./profile-image.controller.js";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: AuthSession.name, schema: AuthSessionSchema },
      { name: AccessToken.name, schema: AccessTokenSchema },
    ]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.getOrThrow<string>("ACCESS_JWT_SECRET");
        config.getOrThrow<string>("REFRESH_JWT_SECRET");
        return {
          secret,
          signOptions: {
            algorithm: "HS256",
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
            issuer: JWT_ISSUER,
            audience: JWT_AUDIENCE,
          },

          verifyOptions: {
            algorithms: ["HS256"],
            issuer: JWT_ISSUER,
            audience: JWT_AUDIENCE,
          },
        };
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }]),
  ],
  controllers: [AuthController, ProfileImageController],
  providers: [ProfileStorage, AuthService, AccessTokenGuard, AdminGuard, SessionThrottlerGuard],
  exports: [AuthService, AccessTokenGuard, AdminGuard, JwtModule],
})
export class AuthModule {}
