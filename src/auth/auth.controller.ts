import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Req, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { AccessTokenGuard, type AuthenticatedRequest } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { AuthResponseDto, LoginDto, SignupDto, UserResponseDto } from "./dto/auth.dto.js";

@ApiTags("Auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "이메일과 비밀번호로 회원가입" })
  @ApiCreatedResponse({ type: AuthResponseDto })
  @ApiBadRequestResponse({ description: "이메일 또는 비밀번호 형식이 잘못되었습니다." })
  @ApiConflictResponse({ description: "이미 사용 중인 이메일입니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  signup(@Body() dto: SignupDto): Promise<AuthResponseDto> {
    return this.auth.signup(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "로그인하고 15분 동안 유효한 JWT 발급" })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiBadRequestResponse({ description: "입력 형식이 잘못되었습니다." })
  @ApiUnauthorizedResponse({ description: "이메일 또는 비밀번호가 올바르지 않습니다." })
  @ApiTooManyRequestsResponse({ description: "같은 IP에서 1분에 10회까지 요청할 수 있습니다." })
  login(@Body() dto: LoginDto): Promise<AuthResponseDto> {
    return this.auth.login(dto);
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
