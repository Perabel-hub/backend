import { ConflictException, Injectable, UnauthorizedException, type OnModuleInit } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { InjectModel } from "@nestjs/mongoose";
import { randomBytes } from "node:crypto";
import { Model } from "mongoose";
import * as argon2 from "argon2";
import { User, type UserDocument } from "../users/user.schema.js";
import { ACCESS_TOKEN_TTL_SECONDS } from "./auth.constants.js";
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
      user = await this.users.create({ email: dto.email, passwordHash });
    } catch (error: unknown) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new ConflictException("이미 사용 중인 이메일입니다.");
      }
      throw error;
    }

    return this.createAuthResponse(user);
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.users.findOne({ email: dto.email }).select("+passwordHash").exec();
    // 존재하지 않는 계정도 해시를 검증해 즉시 실패하는 시간 차이를 줄입니다.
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
    return this.toPublicUser(user);
  }

  private async createAuthResponse(user: UserDocument): Promise<AuthResponseDto> {
    return {
      accessToken: await this.jwt.signAsync({ sub: user._id.toString() }),
      tokenType: "Bearer",
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: this.toPublicUser(user),
    };
  }

  private toPublicUser(user: UserDocument): UserResponseDto {
    return { id: user._id.toString(), email: user.email, createdAt: user.createdAt };
  }
}
