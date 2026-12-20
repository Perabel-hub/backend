export function validateEnvironment(config: Record<string, unknown>) {
  const uri = config.MONGODB_URI;
  const dbName = config.MONGODB_DB_NAME ?? "perabel";
  const accessSecret = config.ACCESS_JWT_SECRET;
  const refreshSecret = config.REFRESH_JWT_SECRET;
  const port = Number(config.PORT ?? 3000);
  const proxyHops = Number(config.TRUST_PROXY_HOPS ?? 0);
  const workerId = Number(config.SNOWFLAKE_WORKER_ID ?? 0);
  if (!Number.isInteger(workerId) || workerId < 0 || workerId > 1023 || config.SNOWFLAKE_WORKER_ID === '') {
    throw new Error('SNOWFLAKE_WORKER_ID must be an integer from 0 to 1023');
  }

  if (typeof uri !== "string" || !(uri.startsWith("mongodb://") || uri.startsWith("mongodb+srv://"))) {
    throw new Error("MONGODB_URI에 MongoDB 연결 주소를 설정하세요.");
  }
  if (typeof dbName !== "string" || !/^[a-zA-Z0-9_-]{1,63}$/.test(dbName)) {
    throw new Error("MONGODB_DB_NAME에 올바른 데이터베이스 이름을 설정하세요.");
  }
  for (const [name, secret] of [
    ["ACCESS_JWT_SECRET", accessSecret],
    ["REFRESH_JWT_SECRET", refreshSecret],
  ]) {
    if (typeof secret !== "string" || Buffer.byteLength(secret.trim()) < 32) {
      throw new Error(`${name}에 32바이트 이상의 무작위 비밀키를 설정하세요.`);
    }
  }
  if (accessSecret === refreshSecret) {
    throw new Error("ACCESS_JWT_SECRET과 REFRESH_JWT_SECRET은 서로 다른 비밀키여야 합니다.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT는 1~65535 사이 정수여야 합니다.");
  }

  if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
    throw new Error("TRUST_PROXY_HOPS는 0 이상의 정수여야 합니다.");
  }
  if (config.ADMIN_USER_IDS !== undefined && (typeof config.ADMIN_USER_IDS !== 'string' ||
    config.ADMIN_USER_IDS.split(',').map(id => id.trim()).filter(Boolean).some(id => !/^(?:[1-9]\d{0,18}|[a-f0-9]{24})$/i.test(id)))) {
    throw new Error('ADMIN_USER_IDS에는 관리자 회원 ID를 쉼표로 구분해 입력하세요.');
  }

  return { ...config, PORT: port, TRUST_PROXY_HOPS: proxyHops, MONGODB_URI: uri, MONGODB_DB_NAME: dbName, ACCESS_JWT_SECRET: accessSecret, REFRESH_JWT_SECRET: refreshSecret };
}
