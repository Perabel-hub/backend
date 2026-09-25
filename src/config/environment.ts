export function validateEnvironment(config: Record<string, unknown>) {
  const uri = config.MONGODB_URI;
  const secret = config.JWT_SECRET;
  const port = Number(config.PORT ?? 3001);

  if (typeof uri !== "string" || !(uri.startsWith("mongodb://") || uri.startsWith("mongodb+srv://"))) {
    throw new Error("MONGODB_URI에 MongoDB 연결 주소를 설정하세요.");
  }
  if (typeof secret !== "string" || Buffer.byteLength(secret.trim()) < 32) {
    throw new Error("JWT_SECRET에 32바이트 이상의 무작위 비밀키를 설정하세요.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT는 1~65535 사이 정수여야 합니다.");
  }

  return { ...config, PORT: port, MONGODB_URI: uri, JWT_SECRET: secret };
}
