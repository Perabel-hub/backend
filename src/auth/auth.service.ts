import { ConflictException, Injectable, UnauthorizedException, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { InjectModel } from "@nestjs/mongoose";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Model } from "mongoose";
import * as argon2 from "argon2";
import { User, type UserDocument } from "../users/user.schema.js";
import { REFRESH_TOKEN_TTL_SECONDS, JWT_ISSUER, JWT_AUDIENCE } from "./auth.constants.js";
import { AuthSession } from "./auth-session.schema.js";
import { isAuthTokenPayload, type AuthTokenPayload } from "./auth-token.js";
import type { AuthResponseDto, LoginDto, SignupDto, UserResponseDto } from "./dto/auth.dto.js";

const HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyPasswordHash!: string;

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(AuthSession.name) private readonly sessions: Model<AuthSession>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await Promise.all([this.users.init(), this.sessions.init()]);
    this.dummyPasswordHash = await argon2.hash(randomBytes(32), HASH_OPTIONS);
  }

  async signup(dto: SignupDto): Promise<AuthResponseDto> {
    const passwordHash = await argon2.hash(dto.password, HASH_OPTIONS);
    let user: UserDocument;

    try {
      user = await this.users.create({ userId: dto.id, passwordHash });
    } catch (error: unknown) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new ConflictException("이미 사용 중인 아이디입니다.");
      }
      throw error;
    }

    return this.createAuthResponse(user);
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.users.findOne({ userId: dto.id }).select("+passwordHash").exec();
    const valid = await argon2.verify(user?.passwordHash ?? this.dummyPasswordHash, dto.password);
    if (!user || !valid) {
      throw new UnauthorizedException("아이디 또는 비밀번호가 올바르지 않습니다.");
    }

    return this.createAuthResponse(user);
  }

  async me(userId: string): Promise<UserResponseDto> {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new UnauthorizedException("유효하지 않은 로그인입니다.");
    }
    return { id: user._id.toString(), userId: user.userId, createdAt: user.createdAt };
  }

  async refresh(refreshToken: string): Promise<AuthResponseDto> {
    const payload = await this.verifyToken(refreshToken, "refresh");
    const user = await this.users.findById(payload.sub).exec();
    if (!user) {
      await this.sessions.deleteOne({ _id: payload.sid, userId: payload.sub }).exec();
      throw new UnauthorizedException("유효하지 않은 로그인입니다.");
    }

    const tokens = await this.createTokens(payload.sub, payload.sid);
    // Compare-and-swap makes a refresh token usable exactly once, even across servers.
    const session = await this.sessions.findOneAndUpdate(
      {
        _id: payload.sid,
        userId: payload.sub,
        refreshTokenHash: this.hashToken(refreshToken),
        expiresAt: { $gt: new Date() },
      },
      { $set: { refreshTokenHash: this.hashToken(tokens.refreshToken), expiresAt: tokens.expiresAt } },
      { returnDocument: "after" },
    ).exec();

    if (!session) {
      // Reusing a rotated token revokes the whole login session, including its access tokens.
      await this.sessions.deleteOne({ _id: payload.sid, userId: payload.sub }).exec();
      throw new UnauthorizedException("유효하지 않거나 이미 사용된 갱신 토큰입니다. 다시 로그인하세요.");
    }
    return this.authResponse(user, tokens);
  }

  async logout(refreshToken: string): Promise<void> {
    const payload = await this.verifyToken(refreshToken, "refresh");
    await this.sessions.deleteOne({ _id: payload.sid, userId: payload.sub }).exec();
  }

  async authenticateAccessToken(accessToken: string): Promise<string> {
    const payload = await this.verifyToken(accessToken, "access");
    const [session, user] = await Promise.all([
      this.sessions.exists({ _id: payload.sid, userId: payload.sub, expiresAt: { $gt: new Date() } }),
      this.users.exists({ _id: payload.sub }),
    ]);
    if (!session || !user) {
      throw new UnauthorizedException("유효하지 않거나 만료된 로그인입니다.");
    }
    return payload.sub;
  }

  private async verifyToken(token: string, type: AuthTokenPayload["type"]): Promise<AuthTokenPayload> {
    try {
      const payload: unknown = await this.jwt.verifyAsync(token, {
        secret: this.config.getOrThrow<string>(type === "access" ? "ACCESS_JWT_SECRET" : "REFRESH_JWT_SECRET"),
        algorithms: ["HS256"],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (!isAuthTokenPayload(payload, type)) throw new Error("Invalid token claims");
      return payload;
    } catch {
      throw new UnauthorizedException("유효하지 않거나 만료된 로그인입니다.");
    }
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private async createTokens(userId: string, sessionId: string) {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + REFRESH_TOKEN_TTL_SECONDS;
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync({ sub: userId, sid: sessionId, jti: randomUUID(), type: "access", iat: issuedAt }),
      this.jwt.signAsync(
        { sub: userId, sid: sessionId, jti: randomUUID(), type: "refresh", iat: issuedAt },
        {
          secret: this.config.getOrThrow<string>("REFRESH_JWT_SECRET"),
          algorithm: "HS256",
          expiresIn: REFRESH_TOKEN_TTL_SECONDS,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
      ),
    ]);
    return { accessToken, refreshToken, expiresAt: new Date(expiresAt * 1000) };
  }

  private async createAuthResponse(user: UserDocument): Promise<AuthResponseDto> {
    const sessionId = randomUUID();
    const tokens = await this.createTokens(user._id.toString(), sessionId);
    await this.sessions.create({
      _id: sessionId,
      userId: user._id.toString(),
      refreshTokenHash: this.hashToken(tokens.refreshToken),
      expiresAt: tokens.expiresAt,
    });
    return this.authResponse(user, tokens);
  }

  private authResponse(user: UserDocument, tokens: { accessToken: string; refreshToken: string }): AuthResponseDto {
    return {
      refreshToken: tokens.refreshToken,
      accessToken: tokens.accessToken,
      user: { id: user._id.toString(), userId: user.userId, createdAt: user.createdAt },
    };
  }
}
