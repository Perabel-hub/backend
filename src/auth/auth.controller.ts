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
import { AuthResponseDto, LoginDto, RefreshTokenDto, SignupDto, UserResponseDto } from "./dto/auth.dto.js";

@ApiTags("Auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "아이디와 비밀번호로 회원가입" })
  @ApiCreatedResponse({ type: AuthResponseDto })
  @ApiBadRequestResponse({ description: "아이디 또는 비밀번호 형식이 잘못되었습니다." })
  @ApiConflictResponse({ description: "이미 사용 중인 아이디입니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  signup(@Body() dto: SignupDto): Promise<AuthResponseDto> {
    return this.auth.signup(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "로그인하고 accessToken(15분)과 refreshToken(7일) 발급" })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiBadRequestResponse({ description: "입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "아이디 또는 비밀번호가 올바르지 않습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  login(@Body() dto: LoginDto): Promise<AuthResponseDto> {
    return this.auth.login(dto);
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "refreshToken을 한 번 사용해 두 토큰을 새로 발급" })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiBadRequestResponse({ description: "refreshToken 입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "갱신 토큰이 만료·폐기되었거나 이미 사용되었습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  refresh(@Body() dto: RefreshTokenDto): Promise<AuthResponseDto> {
    return this.auth.refresh(dto.refreshToken);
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
