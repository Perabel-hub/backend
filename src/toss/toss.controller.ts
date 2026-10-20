import { Controller, Get } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { TossService } from "./toss.service.js";

@ApiTags("Toss")
@Controller("toss")
export class TossController {
  constructor(private readonly toss: TossService) {}

  @Get("rate")
  asyncrate(): Promise<number> {
    return this.toss.rate();
  }
}
