import { ValidationPipe, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { apiReference } from "@scalar/nestjs-api-reference";
import { configureRequestLogging } from "./request-logging.js";

export function configureApp(app: INestApplication): void {
  configureRequestLogging(app);

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    }),
  );

  const config = new DocumentBuilder()
    .setTitle("Perabel API")
    .setDescription("Perabel API Documentation")
    .setVersion(app.get(ConfigService).get<string>("VERSION") ?? "1.0.0")
    .addServer("/")
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup("docs", app, document, {
    ui: false,
    raw: ["json"],
    jsonDocumentUrl: "/openapi.json",
  });
  app.use("/docs", apiReference({ url: "/openapi.json" }));
}
