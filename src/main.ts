import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module.js";
import { configureApp } from "./app.config.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  configureApp(app);
  app.enableShutdownHooks();
  app.enableCors({origin:(process.env.FRONTEND_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,https://front.perabel.xyz').split(',').map(value=>value.trim())});

  const port = app.get(ConfigService).getOrThrow<number>("PORT");
  const host = app.get(ConfigService).get<string>("HOST") ?? "127.0.0.1";
  await app.listen(port, host);
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
