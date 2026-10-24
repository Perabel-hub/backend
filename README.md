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

기본 `.env` 설정에서는 <http://localhost:3000/docs>에서 Scalar가 열립니다. 로컬 npm 실행에서는 서버가 기본적으로 `127.0.0.1`에 바인딩하며, `HOST`로 변경할 수 있습니다. `PORT`를 생략하면 `3001`, `VERSION`을 생략하면 `1.0.0`입니다. 환경변수를 바꾸면 서버를 재시작하세요. 터미널에서 지정한 환경변수는 `.env`보다 우선합니다.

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

## API

| 메서드 | 경로 | 기능 | 인증 |
| --- | --- | --- | --- |
| POST | `/auth/signup` | 회원가입 및 토큰 발급 | 없음 |
| POST | `/auth/login` | 아이디·비밀번호 로그인 및 새 세션 생성 | 없음 |
| POST | `/auth/refresh` | 두 토큰 갱신 및 refreshToken 교체 | 본문의 refreshToken |
| POST | `/auth/logout` | 해당 로그인 세션 폐기 | 본문의 refreshToken |
| GET | `/auth/me` | 현재 회원 정보 | Bearer accessToken |

회원가입·로그인 요청:

```json
{
  "id": "helloworld",
  "password": "CorrectHorseBatteryStaple1!"
}
```

회원가입은 `201`, 로그인·갱신은 `200`으로 아래 형식의 응답을 반환합니다. 기존 `accessToken`, `refreshToken`, `user` 응답 구조를 유지합니다.

```json
{
  "accessToken": "15분 동안 유효한 JWT",
  "refreshToken": "7일 동안 유효한 JWT",
  "user": {
    "id": "507f1f77bcf86cd799439011",
    "userId": "helloworld",
    "createdAt": "2026-10-24T00:00:00.000Z"
  }
}
```

입력 `id`는 8~30자이며 앞뒤 공백을 제거하고 소문자로 저장합니다. 응답의 `user.id`는 MongoDB 회원 ID이고 `user.userId`가 로그인 아이디입니다. 가입 비밀번호는 8~128자이며 공백을 포함해 입력 그대로 해시합니다. 아이디 중복 가입은 `409`, 입력 오류는 `400`, 로그인 실패나 유효하지 않은 토큰은 `401`입니다. 가입·로그인·갱신·로그아웃은 각각 같은 IP에서 1분에 10회로 제한하며 초과하면 `429`를 반환합니다.

### 갱신과 로그아웃

`POST /auth/refresh`와 `POST /auth/logout`은 다음 JSON 본문을 사용합니다. accessToken이 만료되어도 호출할 수 있으며, Authorization 헤더는 필요하지 않습니다.

```json
{
  "refreshToken": "로그인 또는 직전 갱신에서 받은 refreshToken"
}
```

갱신 성공 시 응답의 **accessToken과 refreshToken을 모두 교체**하세요. 새 refreshToken은 발급 시점부터 7일 동안 유효합니다. 갱신 전 accessToken은 기존 15분 만료 시점까지 사용할 수 있습니다. 다만 로그아웃·갱신 토큰 재사용·세션 만료 시에는 그 세션에서 발급한 모든 accessToken도 즉시 거부합니다.

사용한 refreshToken은 다시 사용할 수 없습니다. 재사용이 감지되면 해당 세션 전체를 폐기하고 `401`을 반환합니다. 클라이언트는 여러 요청에서 `401`이 발생하더라도 **갱신 요청을 하나만 실행하고 그 결과를 공유**해야 합니다. 같은 refreshToken으로 동시에 갱신하면 하나만 성공하며 재사용 감지로 새 토큰도 무효화됩니다. 네트워크 오류로 갱신 응답을 잃은 경우에도 이전 토큰 재전송은 세션을 폐기하므로 다시 로그인해야 합니다.

로그아웃은 `204`와 빈 본문을 반환하고 해당 로그인 세션을 즉시 삭제합니다. 서명과 만료가 유효한 refreshToken이라면 이미 로그아웃한 세션에도 `204`를 반환합니다. 같은 세션에서 교체된 이전 refreshToken으로도 로그아웃할 수 있습니다. 만료·위조·잘못된 유형의 토큰은 `401`입니다. 다른 기기나 별도 로그인으로 만든 세션에는 영향을 주지 않습니다.

### Scalar에서 확인

1. `/docs`에서 `POST /auth/signup`에 아이디와 비밀번호를 입력합니다.
2. 응답의 `accessToken`을 `GET /auth/me`의 Bearer 인증에 입력합니다.
3. `POST /auth/refresh` 본문에 `refreshToken`을 넣고 새 토큰 두 개를 받습니다.
4. `POST /auth/logout`에 새 `refreshToken`을 보내 `204`를 확인합니다.
5. 로그아웃한 세션의 accessToken으로 `/auth/me`를 요청하면 `401`을 반환합니다.

OpenAPI 명세는 `/openapi.json`에 있습니다. Scalar UI를 처음 불러올 때는 CDN에 접근할 수 있어야 합니다.

## 인증 구현

비밀번호는 Argon2id로 해시하고 API 응답에 포함하지 않습니다. 아이디 중복은 MongoDB 고유 인덱스로 막습니다. JWT는 서로 다른 키로 서명하며 HS256 알고리즘·발급자·대상·만료·토큰 유형·회원 ID·세션 ID·토큰 ID를 검증합니다. refreshToken을 Bearer 인증에 사용하거나 accessToken으로 갱신할 수 없습니다.

로그인마다 MongoDB `authsessions` 컬렉션에 별도 세션을 생성합니다. refreshToken 원문은 저장하지 않고 SHA-256 해시만 저장합니다. 갱신은 현재 해시와 만료 시간을 조건으로 원자적으로 교체하므로 여러 서버의 동시 요청에도 한 번만 성공합니다. TTL 인덱스가 만료 세션을 정리하며, 삭제가 지연돼도 요청 시 만료를 검사합니다. 보호 API는 DB의 세션과 회원 존재 여부도 확인하므로 로그아웃이나 회원 삭제가 반영됩니다.

배포 후 기존에 발급한 세션 ID 없는 토큰은 사용할 수 없으므로 한 번 다시 로그인해야 합니다. 비밀번호 재설정과 전체 기기 로그아웃 API는 이 구현에 포함하지 않습니다.

요청 제한은 서버 메모리에 저장됩니다. 여러 서버로 배포할 때는 공유 저장소와 신뢰할 프록시 범위를 설정해야 합니다. 운영에서는 HTTPS와 인증이 설정된 MongoDB를 사용하세요.

## 빌드와 테스트

```bash
npm run build
npm run start:prod
npm test
```

`npm test`는 빌드 후 별도의 임시 MongoDB를 실행하여 HTTP 통합 테스트를 수행합니다. 개발 DB와 `.env`는 변경하지 않습니다. 최초 실행 때 MongoDB 8.0.17 바이너리를 `.tmp/mongodb-binaries`에 다운로드하므로 인터넷이 필요합니다. 테스트가 끝나면 임시 서버와 데이터를 정리합니다.

정상 가입·로그인, 비밀번호와 갱신 토큰의 해시 저장, 입력 검증, 동시 중복 가입, JWT 위조·만료·클레임 오류, 갱신 및 재사용 차단, 동시 갱신, 로그아웃과 갱신의 경합, 세션별 로그아웃, 만료 세션·삭제된 회원, 요청 제한을 검증합니다.

참고: [NestJS MongoDB](https://docs.nestjs.com/techniques/mongodb), [NestJS 인증](https://docs.nestjs.com/security/authentication), [OWASP 비밀번호 저장](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
