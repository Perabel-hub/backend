import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsString, MaxLength, MinLength } from "class-validator";

export class SignupDto {
  @ApiProperty({ example: "helloworld", maxLength: 30 })
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value))
  @MinLength(8)
  @MaxLength(30)
  id!: string;

  @ApiProperty({
    example: "password1!",
    minLength: 8,
    maxLength: 128,
    writeOnly: true,
    description: "8~128자. 공백과 특수문자를 사용할 수 있습니다.",
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class LoginDto {
  @ApiProperty({ example: "helloworld", maxLength: 30 })
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value))
  @MinLength(8)
  @MaxLength(30)
  id!: string;

  @ApiProperty({ example: "CorrectHorseBatteryStaple1!", writeOnly: true })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class UserResponseDto {
  @ApiProperty({ example: "507f1f77bcf86cd799439011" })
  id!: string;

  @ApiProperty({ example: "helloworld" })
  userId!: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: Date;
}

export class AuthResponseDto {
  @ApiProperty({ description: "요청 시 Bearer 인증에 사용할 JWT" })
  accessToken!: string;

  @ApiProperty({ description: "갱신·로그아웃 요청 본문에 사용할 7일 유효 JWT. 갱신 시 교체됩니다." })
  refreshToken!: string;

  @ApiProperty({ type: UserResponseDto })
  user!: UserResponseDto;
}

export class RefreshTokenDto {
  @ApiProperty({ description: "로그인 또는 직전 갱신에서 받은 refreshToken", writeOnly: true, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refreshToken!: string;
}
