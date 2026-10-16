import { Controller, Get, Header } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from "@nestjs/swagger";

@ApiTags("Ping")
@Controller()
export class AppController {
  @Get("ping")
  @Header("Content-Type", "text/plain; charset=utf-8")
  @ApiOperation({
    summary: "ping을 보내면 pong을 반환합니다 !!",
    description: "요청 본문이나 인증 없이 GET /ping을 호출하세요~~~~~.",
  })
  @ApiProduces("text/plain")
  @ApiOkResponse({
    description: "서버가 정상적으로 응답했습니다.",
    schema: { type: "string", example: "pong" },
  })
  ping(): string {
    return "pong";
  }
}
