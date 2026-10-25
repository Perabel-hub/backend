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

export class SignupResponseDto {
  @ApiProperty({ type: UserResponseDto })
  user!: UserResponseDto;
}

export class SessionResponseDto extends SignupResponseDto {
  @ApiProperty({ description: "로그인 시 발급되는 7일 유효 JWT. accessToken 재발급에도 같은 값을 사용하며 로그아웃 시 폐기됩니다." })
  refreshToken!: string;
}

export class AccessTokenResponseDto {
  @ApiProperty({ description: "요청 시 Bearer 인증에 사용할 15분 유효 JWT" })
  accessToken!: string;
}

export class RefreshTokenDto {
  @ApiProperty({ description: "로그인에서 받은 refreshToken. 유효기간 동안 같은 값을 사용합니다.", writeOnly: true, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refreshToken!: string;
}
