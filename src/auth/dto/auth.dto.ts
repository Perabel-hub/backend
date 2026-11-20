import { ApiProperty } from "@nestjs/swagger";
import { IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

export class GoogleStartDto {
  @ApiProperty({ required: false, description: "Allowed Google callback URI" })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  redirectUri?: string;
}
export class GoogleCodeDto extends GoogleStartDto {
  @ApiProperty({ writeOnly: true, description: "Google authorization code" })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  code!: string;
  @ApiProperty({ writeOnly: true, description: "PKCE verifier" })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  verifier!: string;
}
export class UserResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() userId!: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: Date;
}
export class RefreshTokenDto {
  @ApiProperty({ writeOnly: true, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refreshToken!: string;
}
export class SessionResponseDto {
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ type: UserResponseDto }) user!: UserResponseDto;
}
export class AccessTokenResponseDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ description: "유효 기간(초), 최대 900초" }) expiresIn!: number;
}
