import { Body, Controller, Get, Header, Headers, HttpCode, HttpStatus, Post, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { AccessTokenGuard, type AuthenticatedRequest } from "./auth.guard.js";
import { SessionThrottlerGuard } from "./session-throttler.guard.js";
import { AuthService } from "./auth.service.js";
import { BlockControlsDto, AccessTokenResponseDto, GoogleCodeDto, GoogleStartDto, RefreshTokenDto, SessionResponseDto, UserResponseDto, UpdateProfileDto } from "./dto/auth.dto.js";

// Logins arrive through the frontend server, so every user shares its IP here.
// The frontend applies the per-user login limit; this only caps the total.
const LOGIN_THROTTLE = { limit: 300, ttl: 60000 };

@ApiTags("Auth")
@Controller("auth")
@UseGuards(SessionThrottlerGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}
  @Header("Cache-Control", "no-store")
  @Post("google/start")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: LOGIN_THROTTLE })
  @ApiOperation({ summary: "Google 로그인 URL과 PKCE 흐름 생성" })
  start(@Body() dto: GoogleStartDto) {
    return this.auth.start(dto.redirectUri);
  }
  @Header("Cache-Control", "no-store")
  @Post("google")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: LOGIN_THROTTLE })
  @ApiOperation({ summary: "Google 코드 검증 후 MongoDB 로그인 세션 생성" })
  @ApiOkResponse({ type: SessionResponseDto })
  google(@Body() dto: GoogleCodeDto) {
    return this.auth.google(dto.code, dto.verifier, dto.redirectUri);
  }
  @Header("Cache-Control", "no-store")
  @Post("accessToken")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOkResponse({ type: AccessTokenResponseDto })
  issueAccessToken(@Body() dto: RefreshTokenDto) {
    return this.auth.issueAccessToken(dto.refreshToken);
  }
  @Header("Cache-Control", "no-store")
  @Post("session")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  session(@Body() dto: RefreshTokenDto) {
    return this.auth.session(dto.refreshToken);
  }
  @Header("Cache-Control", "no-store")
  @Post("block-controls")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: "로그인 계정의 블록 게임 설정 조회 또는 저장" })
  blockControls(@Body() dto: BlockControlsDto) {
    return this.auth.blockControls(dto.refreshToken, dto.userId, dto.controls);
  }

  @Header("Cache-Control", "no-store")
  @Post("profile")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: "로그인 계정의 닉네임을 MongoDB에 저장" })
  updateProfile(@Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(dto.refreshToken, dto.nickname, dto.photo, dto.bio);
  }
  @Header("Cache-Control", "no-store")
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  logout(@Body() dto: RefreshTokenDto) {
    return this.auth.logout(dto.refreshToken);
  }
  @Header("Cache-Control", "no-store")
  @Get("introspect")
  @ApiBearerAuth()
  @Throttle({ default: { limit: 6000, ttl: 60000 } })
  @ApiOperation({ summary: "게임 서버용 access 토큰·MongoDB 세션 유효성 확인" })
  introspect(@Headers("authorization") authorization?: string) {
    const match = /^Bearer ([^\s]+)$/i.exec(authorization || "");
    if (!match) throw new UnauthorizedException();
    return this.auth.introspect(match[1]);
  }
  @Header("Cache-Control", "no-store")
  @Get("me")
  @UseGuards(AccessTokenGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserResponseDto })
  me(@Req() request: AuthenticatedRequest) {
    return this.auth.me(request.userId);
  }
}
