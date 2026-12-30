import { ApiProperty } from "@nestjs/swagger";
import { IsObject, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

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
  @ApiProperty({ required: false }) nickname?: string;
  @ApiProperty({ required: false }) bio?: string;
  @ApiProperty({ required: false }) photo?: string;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: Date;
}
export class RefreshTokenDto {
  @ApiProperty({ writeOnly: true, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refreshToken!: string;
}
export class BlockControlsDto extends RefreshTokenDto {
  @IsString()
  @MaxLength(128)
  userId!: string;

  @IsOptional()
  @IsObject()
  controls?: Record<string, unknown>;
}

export class UpdateProfileDto extends RefreshTokenDto {
  @ApiProperty({ description: "계정 닉네임", minLength: 1, maxLength: 16 })
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  @Matches(/\S/u)
  @Matches(/^[^\u0000-\u001f\u007f]+$/u)
  nickname!: string;
  @ApiProperty({ required: false, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^[^\u0000-\u001f\u007f\u2028\u2029]*$/u)
  bio?: string;
  @ApiProperty({ required: false, maxLength: 80000 })
  @IsOptional()
  @IsString()
  @MaxLength(80000)
  photo?: string;
}
export class SessionResponseDto {
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ type: UserResponseDto }) user!: UserResponseDto;
}
export class AccessTokenResponseDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ description: "유효 기간(초), 최대 900초" }) expiresIn!: number;
}
