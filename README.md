# Perabel backend: Google 로그인과 MongoDB 토큰 관리

`backend`는 Google 로그인, 회원 식별, 토큰 발급·갱신·폐기를 담당합니다. `game-server`는 방과 게임 진행을 담당하고 backend에 access 토큰 유효성을 확인합니다. Google 비밀키, JWT 서명키, MongoDB 접근 권한은 backend에만 둡니다.

## 실행과 설정

Node.js 22 이상, MongoDB가 필요합니다. `.env.example`을 참고해 기존 `.env`에 누락된 항목을 추가하세요. 실제 자격 증명이나 기존 환경 파일을 덮어쓰지 마세요.

```dotenv
PORT=3001
MONGODB_URI=mongodb://127.0.0.1:27017/perabel
ACCESS_JWT_SECRET=<32바이트 이상의 무작위 키>
REFRESH_JWT_SECRET=<서로 다른 32바이트 이상의 무작위 키>
GOOGLE_CLIENT_ID=<Google 웹 클라이언트 ID>
GOOGLE_CLIENT_SECRET=<Google 웹 클라이언트 secret>
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/callback
```

[Google OAuth 설정](https://developers.google.com/identity/protocols/oauth2/web-server)에서 웹 애플리케이션 클라이언트를 만들고 승인된 리디렉션 URI를 `GOOGLE_REDIRECT_URI`와 정확히 맞춥니다. 운영 callback은 `https://<프론트엔드 호스트>/api/auth/callback`입니다. 이 주소는 로그인 화면과 HttpOnly 쿠키를 제공하는 Next.js 서버가 처리하고, Google 코드 교환은 backend에서 처리합니다.

```bash
npm ci
npm run start:dev
# 운영
npm run build
npm run start:prod
# Docker: .env의 설정을 env_file로 전달
docker compose up --build -d
```

기본 포트는 코드에서 3000이므로 프론트엔드와 함께 실행할 때 `.env`에 `PORT=3001`을 설정하세요. Docker Compose는 3001을 사용합니다. `.env`는 이미지에 포함하지 않습니다. Toss 연동은 환율 API를 실제로 호출할 때 인증합니다. Toss 키가 없어도 Google 로그인 서버는 시작됩니다.

## 서버 연결

| 서버 | 로컬 설정 | 운영 예시 |
| --- | --- | --- |
| frontend `AUTH_API_URL` | `http://localhost:3001` | `https://api.perabel.xyz` |
| frontend `NEXT_PUBLIC_PERABEL_SERVER_URL` | `http://localhost:3002` | `https://game.perabel.xyz` |
| game-server `AUTH_API_URL` | `http://localhost:3001` | `https://api.perabel.xyz` |

Docker에서 다른 컨테이너를 호출할 때는 Docker 서비스 DNS나 접근 가능한 backend 주소를 사용합니다. `localhost`는 각 컨테이너 자신입니다. 프론트엔드·backend·game-server를 함께 업데이트해야 합니다.

## API

| 메서드 | 경로 | 용도 |
| --- | --- | --- |
| POST | `/auth/google/start` | Google URL, state, PKCE verifier 생성 |
| POST | `/auth/google` | `{ code, verifier }` 검증 후 `{ refreshToken, user }` 반환 |
| POST | `/auth/accessToken` | `{ refreshToken }`으로 `{ accessToken, expiresIn }` 발급 |
| POST | `/auth/session` | refresh 검증 후 `{ authenticated, userId }` 반환; 토큰을 새로 발급하지 않음 |
| POST | `/auth/logout` | 해당 로그인 세션과 access 토큰 폐기, 성공 시 204 |
| GET | `/auth/me` | Bearer access 토큰으로 사용자 프로필 조회 |
| GET | `/auth/introspect` | Bearer 토큰으로 게임 서버용 `{ authenticated, userId, sessionId, expiresAt }` 반환 |

기존 `/auth/login`, `/auth/signup` 비밀번호 API는 제거했습니다. 기존 비밀번호 회원 데이터는 자동 삭제하거나 Google 이메일과 연결하지 않습니다. Google의 검증된 `sub`에 고유 인덱스를 적용하며 같은 이메일이라도 다른 Google subject는 다른 회원으로 취급합니다. 기존 비밀번호 계정의 세션은 사용할 수 없습니다.

`/docs`에서 Scalar, `/openapi.json`에서 OpenAPI 명세를 확인할 수 있습니다. 인증 API 응답에는 `Cache-Control: no-store`를 적용하고 Google 로그인과 토큰 요청에 속도 제한을 적용합니다. backend에서 보는 호출 IP는 프론트엔드/게임 서버의 주소일 수 있으므로 대규모 배포에서는 프록시의 사용자별 요청 제한도 함께 구성해야 합니다.

## MongoDB 저장과 보안

- `users`: Google subject의 고유 인덱스로 회원 중복 방지. 사용자 입력이나 이메일로 기존 계정에 연결하지 않습니다.
- `authsessions`: 세션 ID, 회원 ID, SHA-256 refresh 토큰 해시, 절대 만료 시각. 7일 만료이며 갱신해도 연장하지 않습니다.
- `accesstokens`: JWT ID, 회원 ID, 세션 ID, SHA-256 access 토큰 해시, 만료 시각. access 토큰은 최대 15분, 세션 종료 시각을 넘지 않습니다.
- 두 토큰 컬렉션에 TTL 인덱스를 적용합니다. [MongoDB TTL 삭제는 비동기](https://www.mongodb.com/docs/manual/core/index-ttl/)이므로 인증 시 만료 시각도 직접 검사합니다.
- JWT 서명·알고리즘·발급자·대상·유형·필수 claims와 MongoDB 등록 해시·세션·회원 존재를 모두 확인합니다. DB에서 개별 access 레코드를 삭제하면 해당 토큰이, 세션을 삭제하면 그 세션의 모든 토큰이 거부됩니다.
- 로그아웃은 세션 삭제를 먼저 수행하여 동시에 access를 발급하더라도 세션이 되살아나지 않습니다. 일시적으로 남은 만료 레코드는 TTL이 정리합니다.
- JWT 원문, Google 토큰과 비밀키는 MongoDB에 저장하지 않습니다. 요청 로그에는 메서드·쿼리를 제외한 경로·IP만 기록합니다.

frontend는 refresh를 HttpOnly/SameSite=Lax 쿠키(운영 Secure)에 보관하며 access는 메모리에서만 사용합니다. Google 흐름의 state와 PKCE verifier는 10분 유효한 HttpOnly 쿠키로 묶습니다. callback은 state를 비교하고 앱 내부 방/로비 경로만 복귀 대상으로 허용합니다.

게임 서버는 서명키나 DB 없이 `/auth/introspect`를 호출합니다. 빈번한 그림 패킷 때문에 동일 토큰 검증 결과를 최대 1초만 재사용합니다. 유휴 연결도 5초마다 확인하며, backend에서 폐기한 세션은 다음 확인 시 연결이 종료됩니다. backend 장애 시 요청은 허용하지 않으며 확인 요청은 3초 후 시간 초과됩니다. 게임 서버에서 로그인이나 갱신·폐기를 수행하지 않습니다.

## 검증

```bash
npm test
```

테스트는 실제 임시 MongoDB에서 Google 응답만 가짜로 대체해 로그인, 회원 중복 방지, 두 토큰의 해시·TTL, 등록되지 않은 토큰 거부, 만료·위조·유형 혼용, 동시 갱신·로그아웃을 확인합니다. 첫 실행은 테스트용 MongoDB 바이너리를 다운로드할 수 있습니다. 실제 Google 계정 로그인은 유효한 OAuth 자격 증명 등록 후 별도로 확인해야 합니다.

### 로컬·운영 Google callback 분리

`POST /auth/google/start`와 `POST /auth/google`는 선택적으로 `redirectUri`를 받습니다. 생략하면 `GOOGLE_REDIRECT_URI`를 사용합니다. 요청 값은 기본 URI, `http://localhost:3000/api/auth/callback`, `http://127.0.0.1:3000/api/auth/callback`, `GOOGLE_REDIRECT_URIS`의 쉼표로 구분한 URI 목록만 허용합니다. 로컬 frontend는 자신의 callback을 시작과 코드 교환 양쪽에 전달합니다. 사용하는 모든 주소를 Google Console의 승인된 리디렉션 URI에도 등록해야 합니다. 다른 개발 포트는 `GOOGLE_REDIRECT_URIS`에 명시하세요.
