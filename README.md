# NestJS + MongoDB 회원가입·로그인

MongoDB에 회원을 저장하고 JWT로 인증하는 백엔드입니다. Scalar에서 API를 호출할 수 있습니다.

## 로컬 실행

Node.js 22 이상과 MongoDB가 필요합니다. Docker로 MongoDB를 실행하려면 Docker Desktop을 먼저 켜세요.

```bash
npm install
```

프로젝트 루트의 `.env`에 다음 값을 설정하세요. 이미 있는 `.env`는 덮어쓰지 말고 필요한 항목을 추가하세요.

```dotenv
PORT=3000
VERSION=1.0.0
MONGODB_URI=mongodb://127.0.0.1:27017/perabel
ACCESS_JWT_SECRET=
REFRESH_JWT_SECRET=
```

아래 명령을 두 번 실행해 서로 다른 비밀키를 생성한 뒤 `ACCESS_JWT_SECRET`, `REFRESH_JWT_SECRET`에 각각 입력하세요. 각 키는 32바이트 이상이어야 하며, 기존 `JWT_SECRET`은 더 이상 사용하지 않습니다.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

MongoDB Atlas를 쓰면 `MONGODB_URI`를 Atlas에서 제공하는 연결 문자열로 바꾸세요. Atlas의 DB 사용자와 애플리케이션에서 가입하는 회원은 별개입니다. 연결 문자열과 JWT 비밀키는 Git에 올리지 않습니다.

로컬 MongoDB가 필요하면 `docker compose up -d mongodb`로 실행합니다. `127.0.0.1:27017`에서 접근하며 데이터는 Docker 볼륨에 보관됩니다. 이 MongoDB 컨테이너는 인증 없이 로컬에서 개발하기 위한 용도입니다. Atlas를 쓰면 실행할 필요가 없습니다.

```bash
npm run start:dev
```

기본 `.env` 설정에서는 <http://localhost:3000/docs>에서 Scalar가 열립니다. 로컬 npm 실행에서는 서버가 기본적으로 `127.0.0.1`에 바인딩하며, `HOST`로 변경할 수 있습니다. `PORT`를 생략하면 `3000`, `VERSION`을 생략하면 `1.0.0`입니다. 환경변수를 바꾸면 서버를 재시작하세요. 터미널에서 지정한 환경변수는 `.env`보다 우선합니다.

MongoDB 연결 및 아이디 고유 인덱스·세션 TTL 인덱스 생성이 끝나야 서버가 요청을 받습니다. MongoDB에 연결할 수 없거나 필수 설정이 없으면 시작에 실패합니다.

## 개발용 Docker로 실행 — MongoDB Atlas 사용

Docker Desktop을 켜고 프로젝트 폴더에서 실행하세요. 이 방법은 로컬 Node.js 설치가 필요하지 않습니다.

`.env`에는 `MONGODB_URI`를 Atlas 연결 문자열로 설정하고 `ACCESS_JWT_SECRET`, `REFRESH_JWT_SECRET`을 입력해 두세요. Atlas의 Network Access에는 실행하는 컴퓨터의 공인 IP가 허용되어 있어야 합니다.

```bash
docker compose -f docker-compose.dev.yaml up -d --build backend
docker compose -f docker-compose.dev.yaml ps
docker compose -f docker-compose.dev.yaml logs -f backend
```

`-f`로 개발용 파일을 명시합니다. 기본 `docker-compose.yaml`은 Nginx와 인증서 설정을 사용하는 배포용 구성입니다. `--build`는 현재 소스로 이미지를 빌드하고, `-d`는 백그라운드에서 실행합니다. 로그를 보는 중 `Control + C`를 눌러도 서버는 계속 실행됩니다.

`.env`의 `PORT=3001`이면 <http://localhost:3001/docs>에서 Scalar, <http://localhost:3001/openapi.json>에서 OpenAPI 명세를 확인할 수 있습니다. `PORT`를 생략하면 외부 포트는 `3000`입니다. `/`와 `/ping` 경로는 구현되어 있지 않습니다.

컨테이너 내부는 `HOST=0.0.0.0`, `PORT=3000`으로 고정하고, `ports`로 컴퓨터의 `127.0.0.1:${PORT:-3000}`에 연결합니다. `expose`만으로는 컴퓨터의 브라우저에서 접속할 수 없습니다. 다른 프로그램이 같은 포트를 사용 중이면 외부 포트를 바꾸세요.

```bash
PORT=3002 docker compose -f docker-compose.dev.yaml up -d --build backend
```

이 경우 접속 주소는 <http://localhost:3002/docs>입니다.

이 구성은 빌드한 서버를 실행하므로 코드 변경이 자동 반영되지 않습니다. 코드 변경 후에는 다시 빌드하고, `.env` 변경도 `up`으로 적용하세요. 단순 `restart`는 변경된 환경변수를 반영하지 않습니다.

```bash
docker compose -f docker-compose.dev.yaml up -d --build backend
```

서버 중지:

```bash
docker compose -f docker-compose.dev.yaml stop backend
```

Dockerfile은 빌드 후 실행에 필요한 의존성과 결과물만 최종 이미지에 넣고 일반 사용자로 실행합니다. `.dockerignore`가 `.env`, Git 정보, 로컬 `node_modules` 등을 빌드 대상에서 제외하며 Compose가 실행 시 환경변수를 전달합니다. 상태 확인은 `/openapi.json`의 HTTP 응답을 사용합니다.

## API 요청 로그

요청이 들어오면 NestJS의 `HTTP` 로그에 HTTP 메서드, API 경로, 요청 IP가 한 줄로 기록됩니다. 인증 실패나 없는 경로의 요청도 기록하며, 요청 본문·인증 헤더·쿼리 값은 기록하지 않습니다.

```text
[HTTP] {"method":"POST","path":"/auth/login","ip":"203.0.113.10"}
```

로컬 실행에서는 실행 터미널에서, Docker에서는 아래 명령으로 확인합니다.

```bash
# 운영
docker compose logs -f backend
# 개발
docker compose -f docker-compose.dev.yaml logs -f backend
```

`TRUST_PROXY_HOPS`는 신뢰할 앞단 프록시 수이며 기본값은 `0`입니다. 운영 Compose는 Nginx 한 대를 거치므로 `1`, 개발 Compose는 직접 접속하므로 `0`으로 지정합니다. 운영에서는 Nginx가 `X-Forwarded-For`에 덧붙인 클라이언트 IP를 사용합니다. 이 설정은 백엔드에 직접 외부 접속할 수 없고 모든 외부 요청이 Nginx를 거치는 현재 구성을 전제로 합니다. 프록시 구성이 바뀌면 이 값도 함께 확인하세요.

## API

| 메서드 | 경로 | 기능 | 인증 |
| --- | --- | --- | --- |
| POST | `/auth/signup` | 회원가입, 회원 정보만 반환 | 없음 |
| POST | `/auth/login` | 새 로그인 세션 및 refreshToken 발급 | 없음 |
| POST | `/auth/accessToken` | accessToken 최초 발급·재발급 | 본문의 refreshToken |
| POST | `/auth/logout` | 해당 로그인 세션 폐기 | 본문의 refreshToken |
| GET | `/auth/me` | 현재 회원 정보 | Bearer accessToken |

accessToken 발급 API는 `POST /auth/accessToken` 하나입니다. 기존 `/auth/token`과 `/auth/refresh`는 제거되어 `404`를 반환합니다.

### 회원가입과 로그인

회원가입·로그인 요청:

```json
{
  "id": "helloworld",
  "password": "CorrectHorseBatteryStaple1!"
}
```

회원가입은 `201`과 `{ "user": { "id": "...", "userId": "helloworld", "createdAt": "..." } }`를 반환합니다. 토큰이나 로그인 세션을 생성하지 않으므로 가입 후 로그인하세요.

로그인은 `200`으로 다음 응답을 반환합니다. **refreshToken은 로그인에서만 생성하고 accessToken은 별도 API에서 발급합니다.**

```json
{
  "refreshToken": "로그인 시 발급된 7일 유효 JWT",
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "userId": "helloworld",
    "createdAt": "2026-10-24T00:00:00.000Z"
  }
}
```

입력 `id`는 8~30자이며 앞뒤 공백을 제거하고 소문자로 저장합니다. 응답의 `user.id`는 MongoDB 회원 ID이고 `user.userId`가 로그인 아이디입니다. 가입 비밀번호는 8~128자이며 공백을 포함해 입력 그대로 해시합니다. 아이디 중복 가입은 `409`, 입력 오류는 `400`, 로그인 실패나 유효하지 않은 토큰은 `401`입니다. 가입·로그인·accessToken 발급·로그아웃은 각각 같은 IP에서 1분에 10회로 제한하며 초과하면 `429`를 반환합니다.

### accessToken 발급·재발급

`POST /auth/accessToken`에 로그인에서 받은 refreshToken을 보냅니다. Authorization 헤더는 필요하지 않습니다.

```json
{
  "refreshToken": "로그인에서 받은 refreshToken"
}
```

성공하면 `200`으로 **accessToken만** 반환합니다.

```json
{
  "accessToken": "15분 동안 유효한 JWT"
}
```

이 accessToken을 보호 API의 `Authorization: Bearer <accessToken>`에 사용하세요. 15분 후 만료되면 **로그인에서 받은 동일한 refreshToken**으로 `/auth/accessToken`을 다시 호출하고 accessToken만 새 값으로 저장합니다.

refreshToken은 반복·동시 요청에도 교체되지 않으며, 로그인 시 정해진 7일 만료 시각도 연장하지 않습니다. 유효기간 내에는 로그아웃할 때까지 같은 값을 사용합니다. refreshToken 또는 세션이 만료되면 다시 로그인해야 합니다. 기존 accessToken도 자신의 만료 시각까지 사용할 수 있지만, 로그아웃·세션 만료·회원 삭제 후에는 거부합니다.

### 로그아웃

`POST /auth/logout`에도 로그인에서 받은 동일한 refreshToken을 JSON 본문으로 보냅니다. 성공 시 `204`와 빈 본문을 반환하고 해당 로그인 세션을 삭제합니다. 이후 이 refreshToken으로 accessToken을 발급할 수 없으며, 해당 세션에서 이미 발급한 모든 accessToken도 즉시 거부합니다.

서명과 만료가 유효한 refreshToken이라면 이미 로그아웃한 세션에도 `204`를 반환합니다. 만료·위조·잘못된 유형의 토큰은 `401`입니다. 다른 기기나 별도 로그인으로 만든 세션에는 영향을 주지 않습니다.

### Scalar에서 확인

1. `/docs`에서 `POST /auth/signup`으로 가입합니다. 기존 계정이라면 생략합니다.
2. `POST /auth/login`에 아이디와 비밀번호를 입력하고 refreshToken을 저장합니다.
3. 해당 refreshToken을 `POST /auth/accessToken` 본문에 넣고 accessToken을 받습니다.
4. accessToken을 `GET /auth/me`의 Bearer 인증에 입력합니다.
5. 같은 refreshToken으로 `/auth/accessToken`을 다시 호출하면 새 accessToken만 반환됩니다.
6. `POST /auth/logout`에 동일한 refreshToken을 보내 `204`를 확인합니다.
7. 이후 accessToken 재발급과 해당 세션의 accessToken을 사용한 `/auth/me`는 모두 `401`을 반환합니다.

OpenAPI 명세는 `/openapi.json`에 있습니다. Scalar UI를 처음 불러올 때는 CDN에 접근할 수 있어야 합니다.

## 인증 구현

비밀번호는 Argon2id로 해시하고 API 응답에 포함하지 않습니다. 아이디 중복은 MongoDB 고유 인덱스로 막습니다. JWT는 서로 다른 키로 서명하며 HS256 알고리즘·발급자·대상·만료·토큰 유형·회원 ID·세션 ID·토큰 ID를 검증합니다. refreshToken을 Bearer 인증에 사용하거나 accessToken으로 새 accessToken을 발급할 수 없습니다.

로그인마다 MongoDB `authsessions` 컬렉션에 별도 세션을 생성합니다. refreshToken 원문은 저장하지 않고 SHA-256 해시만 저장합니다. accessToken 발급은 refreshToken의 서명·만료, 저장된 해시, 세션 만료, 회원 존재 여부를 검증하고 DB 세션을 변경하지 않습니다. refreshToken 회전과 재사용에 따른 세션 폐기는 수행하지 않습니다.

로그아웃은 제출한 refreshToken의 해시와 일치하는 세션을 삭제합니다. TTL 인덱스는 만료 세션을 정리하며, 삭제가 지연돼도 요청 시 만료를 검사합니다. 보호 API도 세션과 회원 존재 여부를 확인하므로 로그아웃과 회원 삭제가 반영됩니다. 로그아웃과 accessToken 발급이 동시에 진행되더라도 폐기된 세션의 accessToken은 사용할 수 없습니다.

기존 클라이언트는 회원가입 후 로그인하고, `/auth/accessToken`으로 발급 경로를 변경해야 합니다. accessToken 발급 응답으로 저장된 refreshToken을 덮어쓰지 마세요. 기존 유효 세션의 DB 해시와 일치하는 refreshToken은 만료 전까지 그대로 사용할 수 있습니다.

요청 제한은 서버 메모리에 저장됩니다. 여러 서버로 배포할 때는 공유 저장소와 신뢰할 프록시 범위를 설정해야 합니다. 운영에서는 HTTPS와 인증이 설정된 MongoDB를 사용하세요. 비밀번호 재설정과 전체 기기 로그아웃 API는 이 구현에 포함하지 않습니다.

## 빌드와 테스트

다른 폴더의 소스는 `src` 기준 별칭인 `#src/`로 가져올 수 있습니다. 예를 들어 `src/constants.ts`는 다음처럼 참조합니다.

```ts
import { REFRESH_TOKEN_TTL_SECONDS, JWT_ISSUER, JWT_AUDIENCE } from "#src/constants.js";
```

`tsconfig.json`의 `paths`는 TypeScript가 `src`의 원본 파일을 찾도록 하고, `package.json`의 `imports`는 Node.js가 `dist`의 빌드 결과를 찾도록 합니다. import에는 `.js` 확장자를 사용합니다. 같은 폴더의 파일은 기존 `./` 상대경로도 사용할 수 있습니다.

```bash
npm run build
npm run start:prod
npm test
```

`npm test`는 빌드 후 별도의 임시 MongoDB를 실행하여 HTTP 통합 테스트를 수행합니다. 개발 DB와 `.env`는 변경하지 않습니다. 최초 실행 때 MongoDB 8.0.17 바이너리를 `.tmp/mongodb-binaries`에 다운로드하므로 인터넷이 필요합니다. 테스트가 끝나면 임시 서버와 데이터를 정리합니다.

회원가입 시 토큰 미발급, 로그인 시 refreshToken 전용 응답, accessToken만 발급하는 단일 경로, 동일 refreshToken의 반복·동시 사용, refresh 해시·만료 시각 유지, 비밀번호와 refreshToken의 해시 저장, 입력 검증, JWT 위조·만료·클레임 오류, 로그아웃 후 모든 accessToken 차단, 발급과 로그아웃의 경합, 세션별 로그아웃, 만료 세션·삭제된 회원, 요청 제한을 검증합니다. 인증 테스트에서는 토스 API 초기화를 대체하여 실제 외부 토큰을 발급하지 않습니다.

참고: [NestJS MongoDB](https://docs.nestjs.com/techniques/mongodb), [NestJS 인증](https://docs.nestjs.com/security/authentication), [OWASP 비밀번호 저장](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
