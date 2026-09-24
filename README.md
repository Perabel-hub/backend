# NestJS + Scalar로 ping/pong 만들기

Scalar에서 `GET /ping` 요청을 보내면 NestJS 서버가 `pong`이라는 문자열을 반환합니다.

## 실행

Node.js 22 이상이 필요합니다.

프로젝트 루트의 `.env` 파일에서 포트와 API 문서 버전을 설정합니다.
처음 설정할 때는 `.env.example`을 참고하세요.

```dotenv
PORT=3000
VERSION=1.0.0
```

```bash
npm install
npm run start:dev
```

`AppModule`의 `ConfigModule.forRoot()`가 `.env`를 읽어서 `process.env.PORT`와 `process.env.VERSION`에 반영합니다.
값이 없으면 포트는 `3001`, 문서 버전은 `1.0.0`을 사용합니다.
터미널에서 전달한 환경변수는 `.env`보다 우선하므로 `PORT=4000 npm run start:dev`로 포트를 바꿀 수도 있습니다.
`.env`를 수정한 후에는 실행 중인 터미널에서 `Control + C`로 서버를 종료하고 다시 실행하세요.
서버는 로컬 컴퓨터에서만 접근할 수 있도록 `127.0.0.1`에 바인딩합니다.

## Scalar에서 요청 보내기

1. 위 예시처럼 `PORT=3000`으로 설정했다면 브라우저에서 <http://localhost:3000/docs>를 엽니다. 다른 포트라면 주소도 맞춰주세요.
2. `GET /ping` 항목을 선택합니다.
3. **Test Request**를 클릭해 요청 패널을 엽니다.
4. **Send**를 클릭합니다. 요청 본문이나 인증 설정은 필요하지 않습니다.
5. 응답 상태가 **200 OK**, 응답 본문이 **pong**인지 확인합니다.

Scalar 화면은 기본 CDN에서 불러오므로 처음 열 때 인터넷 연결이 필요합니다.

터미널에서도 확인할 수 있습니다.

```bash
curl -i http://localhost:3000/ping
```

응답 본문:

```text
pong
```

## 요청이 처리되는 흐름

```text
Scalar (/docs) → GET /ping → AppController.ping() → 200 OK, pong
```

- `src/app.controller.ts`: `@Get('ping')`이 요청을 받고 `return 'pong'`이 응답을 만듭니다.
- `src/app.module.ts`: `.env`를 읽고 컨트롤러를 NestJS에 등록합니다.
- `src/main.ts`: 서버를 시작하고 API 명세와 Scalar 화면을 연결합니다.
- `/openapi.json`: Scalar가 읽는 API 명세입니다. `@nestjs/swagger`가 컨트롤러의 데코레이터를 바탕으로 생성합니다.

## 빌드해서 실행

```bash
npm run build
npm run start:prod
```

참고: [Scalar의 NestJS 연동 문서](https://scalar.com/products/api-references/integrations/nestjs), [NestJS OpenAPI 문서](https://docs.nestjs.com/openapi/introduction), [NestJS 환경변수 설정 문서](https://docs.nestjs.com/techniques/configuration)
