import { Body, Controller, Header, HttpCode, HttpStatus, Module, Post, UseGuards } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { AuthModule } from "#src/auth/auth.module.js";
import { RefreshTokenDto } from "#src/auth/dto/auth.dto.js";
import { SessionThrottlerGuard } from "#src/auth/session-throttler.guard.js";
import { PetrisRank, PetrisRankSchema, PetrisRun, PetrisRunSchema } from "./petris.schema.js";
import { RanksService } from "./ranks.js";

export class StartPetrisDto extends RefreshTokenDto {
  @IsString() @MaxLength(20) mode!: string;
  @IsInt() rules!: number;
}
export class FinishPetrisDto extends RefreshTokenDto {
  @IsUUID() game!: string;
  /** Every move of the game with its time, see `replay.ts`, packed with gzip. */
  @IsString() @MaxLength(90_000) @Matches(/^[A-Za-z0-9+/]+={0,2}$/) record!: string;
}
export class PetrisRanksDto {
  @IsOptional() @IsString() @MaxLength(4096) refreshToken?: string;
}

@ApiTags("Petris")
@Controller("petris")
@UseGuards(SessionThrottlerGuard)
export class PetrisController {
  constructor(private readonly ranks: RanksService) {}
  @Header("Cache-Control", "no-store")
  @Post("start")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: "랭킹에 오를 페트리스 게임의 시드 발급" })
  start(@Body() { refreshToken, mode, rules }: StartPetrisDto) { return this.ranks.start(refreshToken, mode, rules); }

  @Header("Cache-Control", "no-store")
  @Post("finish")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: "페트리스 기록을 다시 계산해 모드별 랭킹에 저장" })
  finish(@Body() { refreshToken, game, record }: FinishPetrisDto) { return this.ranks.finish(refreshToken, game, record); }

  @Header("Cache-Control", "no-store")
  @Post("ranks")
  @HttpCode(HttpStatus.OK)
  // Visitors who are not signed in share the address of the frontend server.
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @ApiOperation({ summary: "페트리스 모드별 랭킹" })
  list(@Body() { refreshToken }: PetrisRanksDto) { return this.ranks.list(refreshToken); }
}

@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: PetrisRun.name, schema: PetrisRunSchema }, { name: PetrisRank.name, schema: PetrisRankSchema }])],
  controllers: [PetrisController],
  providers: [RanksService],
})
export class PetrisModule {}
