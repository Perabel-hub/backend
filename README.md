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
JWT_SECRET=
```

아래 명령으로 비밀키를 생성한 뒤 `JWT_SECRET`에 입력하세요.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

MongoDB Atlas를 쓰면 `MONGODB_URI`를 Atlas에서 제공하는 연결 문자열로 바꾸세요. Atlas의 DB 사용자와 애플리케이션에서 가입하는 회원은 별개입니다. 연결 문자열과 JWT 비밀키는 Git에 올리지 않습니다.

로컬 MongoDB가 필요하면 `docker compose up -d mongodb`로 실행합니다. `127.0.0.1:27017`에서 접근하며 데이터는 Docker 볼륨에 보관됩니다. 이 MongoDB 컨테이너는 인증 없이 로컬에서 개발하기 위한 용도입니다. Atlas를 쓰면 실행할 필요가 없습니다.

```bash
npm run start:dev
```

기본 `.env` 설정에서는 <http://localhost:3000/docs>에서 Scalar가 열립니다. 로컬 npm 실행에서는 서버가 기본적으로 `127.0.0.1`에 바인딩하며, `HOST`로 변경할 수 있습니다. `PORT`를 생략하면 `3001`, `VERSION`을 생략하면 `1.0.0`입니다. 환경변수를 바꾸면 서버를 재시작하세요. 터미널에서 지정한 환경변수는 `.env`보다 우선합니다.

MongoDB 연결 및 이메일 고유 인덱스 생성이 끝나야 서버가 요청을 받습니다. MongoDB에 연결할 수 없거나 필수 설정이 없으면 시작에 실패합니다.

## Docker로 실행 — MongoDB Atlas 사용

Docker Desktop을 켜고 프로젝트 폴더에서 실행하세요. 이 방법은 로컬 Node.js 설치가 필요하지 않습니다.

`.env`에는 `MONGODB_URI`를 Atlas 연결 문자열로 설정하고 `JWT_SECRET`을 입력해 두세요. 기존 Atlas 설정을 그대로 사용할 수 있습니다. Atlas의 Network Access에는 실행하는 컴퓨터의 공인 IP가 허용되어 있어야 합니다.

```bash
docker compose up -d --build api
docker compose ps
docker compose logs -f api
```

`up`은 서버 컨테이너를 생성·실행하고, `--build`는 현재 소스로 이미지를 빌드하며, `-d`는 백그라운드 실행을 뜻합니다. 로그를 보는 중 `Control + C`를 눌러도 서버는 계속 실행됩니다.

`PORT=3000`이면 <http://localhost:3000/docs>에서 Scalar, <http://localhost:3000/ping>에서 서버 응답을 확인할 수 있습니다. 기존 `npm run start:dev` 서버가 같은 포트를 사용 중이면 종료하거나, 다음처럼 다른 외부 포트로 실행하세요.

```bash
PORT=3002 docker compose up -d --build api
```

이 경우 접속 주소는 <http://localhost:3002/docs>입니다. 컨테이너 내부 포트는 항상 `3000`이고 `.env`의 `PORT`는 컴퓨터에 공개할 포트를 정합니다.

코드 변경 후에는 다시 빌드합니다. `.env` 변경도 `up`으로 적용하세요. 단순 `restart`는 변경된 환경변수를 반영하지 않습니다.

```bash
docker compose up -d --build api
```

중지 및 컨테이너 정리:

```bash
docker compose stop api
docker compose down
```

Dockerfile은 빌드 후 실행에 필요한 의존성과 결과물만 최종 이미지에 넣고 일반 사용자로 실행합니다. `.dockerignore`가 `.env`, Git 정보, 로컬 `node_modules` 등을 빌드 대상에서 제외합니다. Compose가 실행 시 연결 주소와 비밀키를 전달합니다.

컨테이너 안에서는 `HOST=0.0.0.0`으로 요청을 받고, 컴퓨터에서는 `127.0.0.1`에만 포트를 공개합니다. `mongodb` 서비스는 `local` 프로필 또는 명시적으로 해당 서비스를 선택할 때만 실행되므로 기본 Docker 실행은 Atlas를 사용하는 NestJS 서버만 띄웁니다.

## API

| 메서드 | 경로 | 기능 | 인증 |
| --- | --- | --- | --- |
| GET | `/ping` | `pong` 응답 | 없음 |
| POST | `/auth/signup` | 회원가입 및 로그인 토큰 발급 | 없음 |
| POST | `/auth/login` | 이메일·비밀번호 로그인 | 없음 |
| GET | `/auth/me` | 현재 회원 정보 | Bearer JWT |

회원가입 요청:

```json
{
  "email": "hello@example.com",
  "password": "CorrectHorseBatteryStaple1!"
}
```

회원가입은 `201`, 로그인은 `200`으로 아래 형식의 응답을 반환합니다.

```json
{
  "accessToken": "발급된 JWT",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "email": "hello@example.com",
    "createdAt": "2026-09-25T00:00:00.000Z"
  }
}
```

이메일은 앞뒤 공백을 제거하고 소문자로 저장합니다. 비밀번호는 15~128자이며 공백을 포함해 입력 그대로 해시합니다. 이메일 중복 가입은 `409`, 입력 오류는 `400`, 로그인 실패나 유효하지 않은 토큰은 `401`입니다. 가입과 로그인은 각각 같은 IP에서 1분에 10회로 제한하며 초과하면 `429`를 반환합니다.

## Scalar에서 확인

1. `/docs`에서 `POST /auth/signup`을 열어 이메일과 비밀번호로 가입합니다.
2. `POST /auth/login`에 같은 정보를 보내 `accessToken`을 받습니다.
3. `GET /auth/me`의 Bearer 인증에 토큰 값만 입력한 다음 요청합니다.
4. 회원 ID, 이메일, 가입 시간이 반환되는지 확인합니다.

OpenAPI 명세는 `/openapi.json`에 있습니다. Scalar UI를 처음 불러올 때는 CDN에 접근할 수 있어야 합니다.

## 인증 범위

비밀번호는 Argon2id로 해시하고 API 응답에 포함하지 않습니다. 이메일 중복은 MongoDB 고유 인덱스로 막아 동시 가입에서도 하나만 저장됩니다. JWT는 발급자·대상·서명·만료를 검증하며 유효기간은 15분입니다.

현재는 가입·로그인·내 정보 조회를 제공하는 기본 구현입니다. 토큰이 만료되면 다시 로그인합니다. 자동 갱신, 서버에서 토큰을 폐기하는 로그아웃, 이메일 소유 확인, 비밀번호 재설정은 아직 구현하지 않았습니다. 클라이언트에서 토큰을 지워도 이미 발급된 토큰은 만료 전까지 유효합니다.

요청 제한은 서버 메모리에 저장됩니다. 여러 서버로 배포할 때는 공유 저장소와 신뢰할 프록시 범위를 설정해야 합니다. 운영에서는 HTTPS와 인증이 설정된 MongoDB를 사용하세요.

## 빌드와 테스트

```bash
npm run build
npm run start:prod
npm test
```

`npm test`는 빌드 후 별도의 임시 MongoDB를 실행하여 HTTP 통합 테스트를 수행합니다. 개발 DB와 `.env`는 변경하지 않습니다. 최초 실행 때 MongoDB 8.0.17 바이너리를 `.tmp/mongodb-binaries`에 다운로드하므로 인터넷이 필요합니다. 테스트가 끝나면 임시 서버와 데이터를 정리합니다.

정상 가입·로그인, 비밀번호 해시 저장, 입력 검증, 동시 중복 가입, JWT 위조·만료·클레임 오류, 삭제된 회원, 요청 제한을 검증합니다.

참고: [NestJS MongoDB](https://docs.nestjs.com/techniques/mongodb), [NestJS 인증](https://docs.nestjs.com/security/authentication), [OWASP 비밀번호 저장](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
