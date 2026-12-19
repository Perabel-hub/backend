import { Controller, Get, Header, Param, Res, StreamableFile } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { ProfileStorage } from "./profile-storage.js";

@Controller("profiles")
export class ProfileImageController {
  constructor(private readonly storage: ProfileStorage) {}

  @Get(":userId/:file")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Cross-Origin-Resource-Policy", "cross-origin")
  async image(@Param("userId") userId: string, @Param("file") file: string, @Res({ passthrough: true }) response: ServerResponse) {
    const bytes = await this.storage.read(`profiles/${userId}/${file}`);
    response.setHeader("Cache-Control", "public, max-age=3600, immutable");
    return new StreamableFile(bytes, { type: "image/webp", length: bytes.length });
  }
}

