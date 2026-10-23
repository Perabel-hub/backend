import { ConflictException, Injectable, UnauthorizedException, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { InjectModel } from "@nestjs/mongoose";
import { randomBytes } from "node:crypto";
import { Model } from "mongoose";
import * as argon2 from "argon2";
import { User, type UserDocument } from "../users/user.schema.js";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS, JWT_ISSUER, JWT_AUDIENCE } from "./auth.constants.js";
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
    private readonly jwt: JwtService,

    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    // 요청을 받기 전에 이메일 고유 인덱스 생성을 완료합니다.
    await this.users.init();
    this.dummyPasswordHash = await argon2.hash(randomBytes(32), HASH_OPTIONS);
  }

  async signup(dto: SignupDto): Promise<AuthResponseDto> {
    const passwordHash = await argon2.hash(dto.password, HASH_OPTIONS);
    let user: UserDocument;

    try {
      user = await this.users.create({ userId: dto.id, passwordHash });
    } catch (error: unknown) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new ConflictException("이미 사용 중인 이메일입니다.");
      }
      throw error;
    }

    return this.createAuthResponse(user);
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.users.findOne({ userId: dto.id }).select("+passwordHash").exec();
    const valid = await argon2.verify(user?.passwordHash ?? this.dummyPasswordHash, dto.password);
    if (!user || !valid) {
      throw new UnauthorizedException("이메일 또는 비밀번호가 올바르지 않습니다.");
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

  private async createRefreshToken(userId: string): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId, type: "refresh" },
      { secret: this.config.getOrThrow<string>("REFRESH_JWT_SECRET"), algorithm: "HS256", expiresIn: REFRESH_TOKEN_TTL_SECONDS, issuer: JWT_ISSUER, audience: JWT_AUDIENCE },
    );
  }

  private async createAccessToken(userId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId, type: "access" });
  }

  private async createAuthResponse(user: UserDocument): Promise<AuthResponseDto> {
    return {
      refreshToken: await this.createRefreshToken(user._id.toString()),
      accessToken: await this.createAccessToken(user._id.toString()),
      user: { id: user._id.toString(), userId: user.userId, createdAt: user.createdAt },
    };
  }
}
