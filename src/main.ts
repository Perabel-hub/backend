import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { apiReference } from "@scalar/nestjs-api-reference";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  const config = new DocumentBuilder()
    .setTitle("Perabel API")
    .setDescription("Perabel API Documentation")
    .setVersion(process.env.VERSION ?? "1.0.0")
    .addServer("/")
    .build();
  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup("docs", app, document, {
    ui: false,
    raw: ["json"],
    jsonDocumentUrl: "/openapi.json",
  });
  app.use("/docs", apiReference({ url: "/openapi.json" }));

  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port, "127.0.0.1");

  console.log(`Scalar: http://localhost:${port}/docs`);
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
