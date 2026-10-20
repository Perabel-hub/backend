import { Module } from "@nestjs/common";
import { TossController } from "./toss.controller.js";
import { TossService } from "./toss.service.js";

@Module({
  controllers: [TossController],
  providers: [TossService],
})
export class TossModule {}
