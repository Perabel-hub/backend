# Perabel 중앙 서버

`backend`는 Google 로그인·회원·인증 토큰·방·채팅·관전·Socket.IO를 처리합니다. 게임 시작·착수·기권·타이머 명령은 NATS를 통해 독립 게임 프로젝트로 전달합니다.

게임 프로젝트: `gomoku-server`, `go-server`, `chess-server`, `janggi-server`, `othello-server`, `yacht-server`, `skullking-server`, `tichu-server`, `mahjong-server`, `yutnori-server`, `mighty-server`, `dixit-server`, `quoridor-server`.

딕싯은 잠시 내려 둔 게임입니다. 서버와 코드는 그대로 있고 새 방만 만들 수 없습니다. 다시 열려면 `src/games/catalog.ts`의 `PUT_AWAY_GAMES`와 frontend `game-catalog.ts`의 `PUT_AWAY_GAMES`에서 `dixit`을 뺍니다.

전체 실행·서비스 역할·NATS 연결·개별 배포·현재 상태 관리의 제한은 [MICROSERVICES.md](./MICROSERVICES.md)를 확인하세요.

## 실행

Node.js 22.16 이상, MongoDB, NATS가 필요합니다. `.env.example`을 `.env`로 복사하고 MongoDB·JWT·Google·NATS 설정을 입력합니다. 비밀키나 실제 `.env`를 커밋하지 않습니다.

```powershell
npm ci
npm run build
npm run start:dev

# 형제 디렉터리에 독립 게임 프로젝트가 준비된 경우 전체 스택 실행
bash scripts/compose-build.sh up -d --build
```

중앙 서버의 개발 포트는 3001입니다. 프론트는 `AUTH_API_URL=http://localhost:3001`, `NEXT_PUBLIC_PERABEL_SERVER_URL=http://localhost:3001`을 사용합니다. 운영의 `api.perabel.net`, `game.perabel.net`는 모두 같은 backend를 가리킵니다.

## 인증 API

| 메서드 | 경로 | 기능 |
| --- | --- | --- |
| POST | `/auth/google/start` | Google URL·state·PKCE verifier 생성 |
| POST | `/auth/google` | Google 코드 교환 및 refresh 토큰 발급 |
| POST | `/auth/accessToken` | refresh 토큰으로 access 토큰 발급 |
| POST | `/auth/session` | refresh 세션 확인 |
| POST | `/auth/logout` | 로그인 세션과 access 토큰 폐기 |
| GET | `/auth/me` | Bearer 토큰으로 회원 정보 조회 |
| GET | `/auth/introspect` | access 토큰과 세션 검증 |

Socket.IO는 같은 프로세스의 `AuthService.introspect()`를 호출합니다. 게임 워커에는 인증 비밀키나 MongoDB 주소를 전달하지 않습니다. Google callback은 프론트의 `/api/auth/callback`이며 Google Console의 승인 URI와 일치해야 합니다.

`/docs`에서 API 문서, `/openapi.json`에서 OpenAPI 정의를 제공합니다.

## 검증

```powershell
npm run typecheck
npm run test:unit         # src/**/*.spec.ts
npm run test:integration  # 빌드 후 test/*.test.mjs
npm test                  # 위 두 테스트를 모두 실행
```

`master`에 push하거나 PR을 만들면 GitHub Actions가 타입 검사와 전체 테스트를 실행합니다. 모두 성공한 `master` 커밋만 배포하며 하나라도 실패하면 운영 서버는 바뀌지 않습니다.

인증 통합 테스트는 테스트용 MongoDB 바이너리를 내려받을 수 있어야 합니다. 독립 게임 프로젝트의 테스트·NATS 통합 확인은 각각의 README와 중앙 구조 문서에 설명되어 있습니다.
