import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Req, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { AccessTokenGuard, type AuthenticatedRequest } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { AccessTokenResponseDto, LoginDto, RefreshTokenDto, SessionResponseDto, SignupDto, SignupResponseDto, UserResponseDto } from "./dto/auth.dto.js";

@ApiTags("Auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "아이디와 비밀번호로 회원가입", description: "회원 정보만 반환합니다. 가입 후 POST /auth/login에서 refreshToken을 발급받으세요." })
  @ApiCreatedResponse({ type: SignupResponseDto })
  @ApiBadRequestResponse({ description: "아이디 또는 비밀번호 형식이 잘못되었습니다." })
  @ApiConflictResponse({ description: "이미 사용 중인 아이디입니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  signup(@Body() dto: SignupDto): Promise<SignupResponseDto> {
    return this.auth.signup(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "로그인하고 refreshToken(7일) 발급", description: "accessToken은 발급하지 않습니다. 받은 refreshToken으로 POST /auth/accessToken을 호출하세요." })
  @ApiOkResponse({ type: SessionResponseDto })
  @ApiBadRequestResponse({ description: "입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "아이디 또는 비밀번호가 올바르지 않습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  login(@Body() dto: LoginDto): Promise<SessionResponseDto> {
    return this.auth.login(dto);
  }

  @Post("accessToken")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "refreshToken으로 accessToken(15분) 발급·재발급",
    description: "로그인에서 받은 refreshToken을 검증하고 accessToken만 반환합니다. refreshToken과 만료 시각은 변경하지 않으며, 로그아웃 또는 만료 전까지 같은 refreshToken을 반복 사용할 수 있습니다.",
  })
  @ApiOkResponse({ type: AccessTokenResponseDto })
  @ApiBadRequestResponse({ description: "refreshToken 입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "refreshToken이 유효하지 않거나 로그인 세션이 만료·폐기되었습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  issueAccessToken(@Body() dto: RefreshTokenDto): Promise<AccessTokenResponseDto> {
    return this.auth.issueAccessToken(dto.refreshToken);
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "해당 로그인 세션의 accessToken과 refreshToken을 즉시 폐기" })
  @ApiNoContentResponse({ description: "로그아웃되었습니다. 이미 폐기한 세션에도 성공을 반환합니다." })
  @ApiBadRequestResponse({ description: "refreshToken 입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "갱신 토큰의 서명·형식·만료가 유효하지 않습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  logout(@Body() dto: RefreshTokenDto): Promise<void> {
    return this.auth.logout(dto.refreshToken);
  }

  @Get("me")
  @UseGuards(AccessTokenGuard)
  @Header("Cache-Control", "no-store")
  @ApiBearerAuth()
  @ApiOperation({ summary: "현재 로그인한 회원 정보 조회" })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({ description: "로그인 토큰이 없거나 유효하지 않습니다." })
  me(@Req() request: AuthenticatedRequest): Promise<UserResponseDto> {
    return this.auth.me(request.userId);
  }
}
