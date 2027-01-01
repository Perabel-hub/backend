import { validBlockControls } from "./block-controls.js";
import { BadRequestException, ConflictException, Injectable, UnauthorizedException, ServiceUnavailableException, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { InjectModel } from "@nestjs/mongoose";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Model } from "mongoose";
import { User, type UserDocument } from "#src/users/user.schema.js";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_TOKEN_TTL_SECONDS, JWT_ISSUER, JWT_AUDIENCE } from "#src/constants.js";
import { AuthSession } from "./auth-session.schema.js";
import { AccessToken } from "./access-token.schema.js";
import { isAuthTokenPayload, type AuthTokenPayload } from "./auth-token.js";
import type { AccessTokenResponseDto, SessionResponseDto, UserResponseDto } from "./dto/auth.dto.js";
import { ProfileStorage } from "./profile-storage.js";
import { adminUserIds } from './admin.guard.js';
import { isSnowflakeId, nextSnowflakeId } from '../ids/snowflake.js';

// MongoDB _id remains internal. Existing accounts retain their original identity.
const accountId = (user: UserDocument) => isSnowflakeId(user.userId) ? user.userId : user._id.toString();
const accountQuery = (id: string) => ({
  ...(isSnowflakeId(id) ? { userId: id } : { _id: id }),
  googleSubject: { $type: 'string' as const },
});

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(AuthSession.name) private readonly sessions: Model<AuthSession>,
    @InjectModel(AccessToken.name) private readonly accessTokens: Model<AccessToken>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly storage: ProfileStorage,
  ) {}
  async onModuleInit() {
    await Promise.all([this.users.init(), this.sessions.init(), this.accessTokens.init()]);
  }
  private googleConfig(requestedRedirectUri?: string) {
    const clientId = this.config.get<string>("GOOGLE_CLIENT_ID");
    const clientSecret = this.config.get<string>("GOOGLE_CLIENT_SECRET");
    const redirectUri = this.config.get<string>("GOOGLE_REDIRECT_URI");
    if (!clientId || !clientSecret || !redirectUri) throw new ServiceUnavailableException("Google login is not configured");
    const uri = new URL(redirectUri);
    if (uri.protocol !== "https:" && !(uri.protocol === "http:" && uri.hostname === "localhost")) throw new ServiceUnavailableException("Google redirect URI must use HTTPS");
    const allowed = new Set([
      redirectUri,
      'http://localhost:3000/api/auth/callback',
      'http://127.0.0.1:3000/api/auth/callback',
      ...(this.config.get<string>("GOOGLE_REDIRECT_URIS") || "").split(",").map(value => value.trim()).filter(Boolean),
    ]);
    const selected = requestedRedirectUri ?? redirectUri;
    if (!allowed.has(selected)) throw new BadRequestException("Google redirect URI is not allowed");
    const selectedUri = new URL(selected);
    if (selectedUri.protocol !== "https:" && !(selectedUri.protocol === "http:" && ["localhost", "127.0.0.1"].includes(selectedUri.hostname)))
      throw new BadRequestException("Google redirect URI must use HTTPS or loopback HTTP");
    return { clientId, clientSecret, redirectUri: selected };
  }
  start(redirectUriOverride?: string) {
    const { clientId, redirectUri } = this.googleConfig(redirectUriOverride);
    const state = randomBytes(32).toString("base64url"),
      verifier = randomBytes(32).toString("base64url");
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return { url: url.toString(), state, verifier };
  }

  async google(code: string, verifier: string, redirectUriOverride?: string) {
    if (typeof code !== "string" || !code || code.length > 4096 || typeof verifier !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(verifier))
      throw new UnauthorizedException("Invalid Google authorization");
    const { clientId, clientSecret, redirectUri } = this.googleConfig(redirectUriOverride);
    let subject: string;
    try {
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({
          code,
          code_verifier: verifier,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(6000),
      });
      const tokens = (await response.json()) as { access_token?: string };
      if (!response.ok || !tokens.access_token) throw new Error("Invalid code");
      // Google validates the access token; identity comes only from its TLS-protected UserInfo endpoint.
      const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(6000),
      });
      const user = (await info.json()) as {
        sub?: unknown;
        email_verified?: unknown;
      };
      if (!info.ok || typeof user.sub !== "string" || !user.sub || user.email_verified !== true) throw new Error("Invalid identity");
      subject = user.sub;
    } catch {
      throw new UnauthorizedException("Google login failed. Please try again.");
    }

    // Never link accounts by client input or email; Google subject is the unique identity.
    const account = await this.users
      .findOneAndUpdate({ googleSubject: subject }, { $setOnInsert: { googleSubject: subject, userId: nextSnowflakeId() } }, { upsert: true, returnDocument: "after", runValidators: true })
      .exec();
    return this.createSessionResponse(account);
  }

  private profile(user: UserDocument): UserResponseDto {
    return { id: accountId(user), userId: accountId(user), createdAt: user.createdAt, ...(user.bio !== undefined ? { bio: user.bio } : {}), ...(user.nickname ? { nickname: user.nickname } : {}), ...(user.profileImageKey ? { photo: this.storage.url(user.profileImageKey) } : {}) };
  }
  async me(userId: string): Promise<UserResponseDto> {
    const user = await this.users.findOne(accountQuery(userId)).exec();
    if (!user) throw new UnauthorizedException("유효하지 않은 로그인입니다.");
    return this.profile(user);
  }
  private async refreshSession(refreshToken: string) {
    const payload = await this.verifyToken(refreshToken, "refresh");
    const [session, user] = await Promise.all([
      this.sessions.findOne({ _id: payload.sid, userId: payload.sub, refreshTokenHash: this.hashToken(refreshToken), expiresAt: { $gt: new Date() } }).exec(),
      this.users.findOne(accountQuery(payload.sub)).exec(),
    ]);
    if (!session || !user) throw new UnauthorizedException("유효하지 않거나 만료된 로그인입니다.");
    return { payload, session, user };
  }
  private isAdmin(userId: string) {
    return adminUserIds(this.config.get('ADMIN_USER_IDS')).includes(userId.toLowerCase());
  }
  /** Test bots are for administrators, and only on a server that turns them on. */
  mayUseTestBots(userId: string) {
    return this.config.get('TEST_BOTS') === 'true' && this.isAdmin(userId);
  }
  async session(refreshToken: string) {
    const { user } = await this.refreshSession(refreshToken);
    return { authenticated: true, userId: accountId(user), isAdmin: this.isAdmin(accountId(user)), ...(this.mayUseTestBots(accountId(user)) ? { testBots: true } : {}), ...(user.bio !== undefined ? { bio: user.bio } : {}), ...(user.nickname ? { nickname: user.nickname } : {}), ...(user.profileImageKey ? { photo: this.storage.url(user.profileImageKey) } : {}) };
  }
  async adminAccounts(userIds: string[]) {
    const [registeredUsers, users] = await Promise.all([
      this.users.countDocuments({ googleSubject: { $type: 'string' } }).exec(),
      this.users.find({ $or: [
        { userId: { $in: userIds.slice(0, 200).filter(isSnowflakeId) } },
        { _id: { $in: userIds.slice(0, 200).filter(id => /^[a-f\d]{24}$/i.test(id)) } },
      ] }).select('_id userId nickname').exec(),
    ]);
    return { registeredUsers, nicknames: Object.fromEntries(users.map(user => [accountId(user), user.nickname || '닉네임 미설정'])) };
  }
  /** Whose login this is. */
  async memberId(refreshToken: string) { return accountId((await this.refreshSession(refreshToken)).user); }
  /** What these members call themselves. Those without a name are left out. */
  async nicknames(userIds: string[]) {
    const users = await this.users.find({ $or: [{ userId: { $in: userIds.filter(isSnowflakeId) } }, { _id: { $in: userIds.filter(id => /^[a-f\d]{24}$/i.test(id)) } }] }).select("_id userId nickname").exec();
    return new Map(users.flatMap(user => user.nickname ? [[accountId(user), user.nickname] as const] : []));
  }
  async blockControls(refreshToken: string, expectedUser: string, controls?: Record<string, unknown>) {
    const { user } = await this.refreshSession(refreshToken);
    if (accountId(user) !== expectedUser) throw new ConflictException("로그인 계정이 변경되었습니다.");
    if (controls === undefined) return { controls: user.blockControls ?? null };
    if (!validBlockControls(controls)) throw new BadRequestException("Invalid block controls");
    const result = await this.users.updateOne({ _id: user._id }, { $set: { blockControls: controls } }).exec();
    if (!result.matchedCount) throw new UnauthorizedException();
    return { controls };
  }

  async updateProfile(refreshToken: string, value: string, photo?: string, bio?: string) {
    const { user } = await this.refreshSession(refreshToken);
    const nickname = typeof value === "string" ? value.trim().normalize("NFC") : "";
    if (!nickname || nickname.length > 16 || /[\u0000-\u001f\u007f]/u.test(nickname))
      throw new BadRequestException("닉네임은 제어 문자를 제외한 1~16자로 입력해 주세요.");
    if (photo !== undefined && typeof photo !== "string") throw new BadRequestException("Invalid profile photo");
    if (bio !== undefined && (typeof bio !== "string" || bio.length > 60 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(bio)))
      throw new BadRequestException("한 줄 소개는 60자 이내로 입력해 주세요.");
    const oldKey = user.profileImageKey;
    const key = photo ? await this.storage.upload(accountId(user), photo) : undefined;
    const updated = await this.users.findOneAndUpdate(
      { _id: user._id, googleSubject: { $type: "string" }, ...(photo !== undefined ? { profileImageKey: oldKey ?? null } : {}) },
      { $set: { nickname, ...(bio !== undefined ? { bio: bio.trim() } : {}), ...(key ? { profileImageKey: key } : {}) }, ...(photo === "" ? { $unset: { profileImageKey: "" } } : {}) },
      { returnDocument: "after", runValidators: true },
    ).exec();
    if (!updated && photo !== undefined) {
      await this.storage.remove(key);
      throw new ConflictException("프로필이 변경되었어요. 다시 시도해 주세요.");
    }
    if (!updated) throw new UnauthorizedException("유효하지 않은 로그인입니다.");
    if (photo !== undefined && oldKey) await this.storage.remove(oldKey);
    return { userId: accountId(updated), nickname: updated.nickname!, ...(updated.bio !== undefined ? { bio: updated.bio } : {}), ...(photo !== undefined || updated.profileImageKey ? { photo: this.storage.url(updated.profileImageKey) } : {}) };
  }
  async issueAccessToken(refreshToken: string): Promise<AccessTokenResponseDto> {
    const { payload, session } = await this.refreshSession(refreshToken);
    const expiresIn = Math.min(ACCESS_TOKEN_TTL_SECONDS, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
    if (expiresIn <= 0) throw new UnauthorizedException();
    const jti = randomUUID();
    const accessToken = await this.jwt.signAsync({ sub: payload.sub, sid: payload.sid, jti, type: "access" }, { expiresIn });
    const claims = this.jwt.decode<AuthTokenPayload>(accessToken);
    await this.accessTokens.create({
      _id: jti,
      userId: payload.sub,
      sessionId: payload.sid,
      tokenHash: this.hashToken(accessToken),
      expiresAt: new Date(claims.exp * 1000),
    });
    return { accessToken, expiresIn };
  }
  async logout(refreshToken: string): Promise<void> {
    const payload = await this.verifyToken(refreshToken, "refresh");
    const removed = await this.sessions.deleteOne({ _id: payload.sid, userId: payload.sub, refreshTokenHash: this.hashToken(refreshToken) }).exec();
    if (removed.deletedCount) await this.accessTokens.deleteMany({ sessionId: payload.sid }).exec();
  }
  async introspect(accessToken: string) {
    const payload = await this.verifyToken(accessToken, "access");
    const [session, token, user] = await Promise.all([
      this.sessions.findOne({ _id: payload.sid, userId: payload.sub, expiresAt: { $gt: new Date() } }).exec(),
      this.accessTokens.exists({
        _id: payload.jti,
        userId: payload.sub,
        sessionId: payload.sid,
        tokenHash: this.hashToken(accessToken),
        expiresAt: { $gt: new Date() },
      }),
      this.users.exists(accountQuery(payload.sub)),
    ]);
    if (!session || !token || !user) throw new UnauthorizedException("유효하지 않거나 만료된 로그인입니다.");
    return {
      authenticated: true,
      userId: payload.sub,
      sessionId: payload.sid,
      expiresAt: Math.min(payload.exp * 1000, session.expiresAt.getTime()),
    };
  }
  async authenticateAccessToken(accessToken: string): Promise<string> {
    return (await this.introspect(accessToken)).userId;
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
  private hashToken(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }
  private async createSessionResponse(user: UserDocument): Promise<SessionResponseDto> {
    const sessionId = randomUUID();
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + REFRESH_TOKEN_TTL_SECONDS;
    const refreshToken = await this.jwt.signAsync(
      { sub: accountId(user), sid: sessionId, jti: randomUUID(), type: "refresh", iat: issuedAt },
      {
        secret: this.config.getOrThrow<string>("REFRESH_JWT_SECRET"),
        algorithm: "HS256",
        expiresIn: REFRESH_TOKEN_TTL_SECONDS,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );
    await this.sessions.create({
      _id: sessionId,
      userId: accountId(user),
      refreshTokenHash: this.hashToken(refreshToken),
      expiresAt: new Date(expiresAt * 1000),
    });
    return { refreshToken, user: this.profile(user) };
  }
}
