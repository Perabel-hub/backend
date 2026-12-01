export interface AuthTokenPayload {
  sub: string;
  sid: string;
  jti: string;
  type: "access" | "refresh";
  exp: number;
}

const UUID_PATTERN = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

export function isAuthTokenPayload(value: unknown, type: AuthTokenPayload["type"]): value is AuthTokenPayload {
  if (typeof value !== "object" || value === null) return false;
  const payload = value as Partial<AuthTokenPayload>;
  return (
    payload.type === type &&
    typeof payload.sub === "string" &&
    /^(?:[1-9]\d{0,18}|[a-f\d]{24})$/i.test(payload.sub) &&
    typeof payload.sid === "string" &&
    UUID_PATTERN.test(payload.sid) &&
    typeof payload.jti === "string" &&
    UUID_PATTERN.test(payload.jti) &&
    typeof payload.exp === "number" &&
    Number.isFinite(payload.exp)
  );
}
