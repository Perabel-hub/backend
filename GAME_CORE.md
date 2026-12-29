# game-core Git 의존성 및 자동 동기화

모든 게임 서버는 vendor 압축 파일 대신 private 저장소 Perabel-hub/game-core의 전체 Git 커밋 SHA를 고정해서 npm으로 설치한다. game-core의 prepare 스크립트가 설치 시 TypeScript 패키지를 빌드한다. 새 커밋에서는 package.json과 package-lock.json을 함께 갱신한다.

## 최초 설정

- GitHub에서 game-core 저장소만 Contents: Read 권한을 갖는 fine-grained PAT를 발급한다.
- 6개 게임 서버 Actions secrets에 GAME_CORE_READ_TOKEN을 등록한다. backend에도 같은 읽기 토큰을 등록할 수 있다.
- 운영 VM에서 배포 계정으로 다음 명령을 실행한다. 토큰은 명령줄 인자나 .env에 넣지 않는다.

```bash
install -d -m 700 ~/.config/perabel
umask 077
read -rsp 'game-core read token: ' token
printf '%s' "$token" > ~/.config/perabel/game-core-token
chmod 600 ~/.config/perabel/game-core-token
unset token
printf '\n'
```

중앙 배포는 `bash scripts/compose-build.sh up -d --build`를 사용한다. 이 스크립트는 VM의 토큰 파일을 읽어 Compose 호스트의 GAME_CORE_READ_TOKEN 환경 변수로 전달하고, BuildKit secret으로만 제공한다. 기존 환경 변수가 있으면 우선 사용한다. Docker Bake에 외부 파일 읽기 권한을 추가할 필요가 없다. 다른 파일 위치가 필요하면 GAME_CORE_TOKEN_FILE에 경로만 설정한다. 로컬 npm ci는 Git Credential Manager 또는 GitHub 읽기 권한이 있는 Git 인증으로 설치한다.

## 자동 동기화

backend의 Synchronize game-core dependencies Actions는 backend master push, game-core master CI 완료 이벤트, 매시간 23분 또는 수동 실행으로 작동한다. 대상은 중앙 스택의 go, gomoku, chess, janggi, othello, yacht, skullking, tichu, mahjong, yutnori, mighty, dixit, quoridor이며 모두 master 브랜치다. poker 서버는 독립적으로 관리하며 필요 시 game-core에서 npm run sync -- poker를 실행한다.

기존 GAME_CORE_SYNC_TOKEN은 backend와 game-core의 Actions에 등록하고 동기화 대상 저장소에 필요한 Contents: Read and write 권한을 부여한다. backend의 의존성 설치에서는 GAME_CORE_READ_TOKEN이 있으면 우선 사용하고 없으면 기존 동기화 토큰을 사용한다.

game-core 커밋을 GitHub에 먼저 push하고, 사용 서버는 그 커밋을 참조한다. 자동 동기화는 기존 Git 의존성과 lockfile을 검사하고 최신 SHA를 적용한 뒤 npm test, NATS 통합 테스트, Docker build를 통과한 변경만 일반 push한다. 동시 변경 시 force push하지 않으며 다음 실행에 재시도한다.

운영 적용 전 읽기 토큰과 VM secret 파일을 준비한다. 토큰 자체는 Git이나 Docker 이미지, 런타임 환경에 포함하지 않는다.
