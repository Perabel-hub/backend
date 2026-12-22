# game-core 자동 동기화

backend의 **Synchronize game-core dependencies** Actions가 공통 라이브러리를 관리한다.
기존 vendor tarball 방식이므로 운영 VM과 Docker 빌드에는 npm registry 인증이 필요하지 않다.

## 자동 실행 조건

- backend의 master push
- game-core의 main push 후 CI 성공 (repository_dispatch)
- 매시간 23분 UTC 주기 점검 (이벤트 누락 대비)
- backend Actions에서 Run workflow 수동 실행

한 실행에서 game-core main의 동일 커밋을 기준으로 6개 서버를 독립적으로 확인한다.
현재 배포 브랜치는 체스만 main, 나머지는 master이다. 브랜치를 바꾸면 해당 서버의
CI, deploy.sh, test/deploy.test.mjs와 이 workflow의 matrix를 함께 변경한다.

## 최초 설정 (관리자 1회)

1. game-core의 main이 GitHub에 push되어 있어야 한다.
2. GitHub에서 fine-grained personal access token 또는 GitHub App 기반 토큰을 준비한다.
   사용자 지정 PAT 방식은 Perabel-hub가 resource owner이며 backend, game-core,
   perabel-go, perabel-gomoku, perabel-chess, perabel-janggi, perabel-othello,
   perabel-poker 8개 저장소에 접근 가능해야 한다. Contents: Read and write를 부여한다.
   조직 승인 정책과 브랜치 보호 규칙을 확인한다.
3. backend와 game-core의 Settings > Secrets and variables > Actions에
   동일한 이름 GAME_CORE_SYNC_TOKEN으로 등록한다 (조직 secret의 접근 범위로 지정해도 된다).
   game-core 쪽 secret이 없으면 즉시 알림만 생략되고 backend의 주기 점검은 작동한다.
4. backend Actions에서 수동 실행하여 6개 결과를 확인한다. 개인 토큰이나 GCP 비밀번호를
   코드에 저장하거나 로그에 출력하지 않는다.

## 릴리스

game-core에서 코드를 수정한 후 `npm version patch --no-git-tag-version`으로
package.json과 package-lock.json 버전을 변경하고 테스트 후 push한다.
호환성 변경은 적절한 minor/major 버전을 지정한다. 동일 버전의 패키지 내용 변경은 오류로
처리되며 이미 더 높은 버전을 사용하는 서버는 다운그레이드하지 않는다.

각 서버는 기존 lockfile 및 tarball 무결성을 검증한다. 새 버전인 경우에만
vendor/*.tgz, package.json, package-lock.json을 갱신한다. npm test, NATS 통합 테스트,
Docker build가 통과한 서버만 일반 push한다. 해당 서버의 기존 Actions가 다시 검증 후
GCP에 배포한다. 다른 서버의 실패가 성공한 서버의 업데이트를 막지 않는다.
자동 push가 브랜치 보호나 동시 수정으로 거부되면 해당 작업은 실패하며 다음 점검에서 재시도한다.
자동 갱신은 backend 자체 배포와 별개이며, 최초 설정 전에는 동작하지 않는다.
