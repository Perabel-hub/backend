# Perabel 중앙 서버와 독립 게임 프로젝트

`backend`는 인증·회원·방·채팅·Socket.IO의 중앙 서버입니다. 프론트는 중앙 서버에만 연결합니다. 게임 요청은 NATS request/reply를 통해 게임별 독립 프로젝트로 전달합니다.

| 프로젝트 | 역할 | 게임 명령 |
| --- | --- | --- |
| `backend` | Google 로그인, 회원, 토큰 검증, 방, 참가·관전·재접속, 채팅, 게임 명령 전달 | 중앙 Socket.IO |
| `gomoku-server` | 오목, 금수, 무르기, 승패·시간 판정 | `gomokuMove`, `gomokuResign`, `gomokuUndo` |
| `go-server` | 바둑 착수·따내기·반복 금지·패스·사석 합의·계가 | `boardMove`, `boardResign` |
| `chess-server` | 체스 합법 이동·체크·체크메이트·무승부 | `boardMove`, `boardResign` |
| `janggi-server` | 장기 이동·장군·궁성·빅장 | `boardMove`, `boardResign` |
| `othello-server` | 오델로 뒤집기·자동 패스·승패 | `boardMove`, `boardResign` |
| `yacht-server`, `skullking-server`, `tichu-server`, `mahjong-server`, `yutnori-server`, `mighty-server`, `dixit-server`, `quoridor-server` | 야추·스컬킹·티츄·마작·윷놀이·마이티·딕싯·쿼리도 규칙, 점수, 시간 초과와 나간 사람의 자동 진행 | `tableAction` |

## 여러 명이 하는 게임

위 여덟 게임은 game-core의 공통 틀(`createTableExecutor`)을 쓰고 상태를 `room.tableGame`에 둡니다. 중앙 서버는 규칙을 모른 채 다음만 처리합니다.

- `view`는 모두에게, `hands[자리]`는 그 자리 사람에게만 보내고 `secret`은 누구에게도 보내지 않습니다. 방장이 게임 설정에서 `openHands`(기본 꺼짐)를 켠 방에서만 관전자에게 모든 `hands`를 보냅니다. 이번 판에 앉았던 사람은 기권하거나 나갔다 관전으로 돌아와도 받지 못합니다.
- 여러 명이 동시에 고르는 단계가 있어 `table:action` 요청은 거절하지 않고 차례로 워커에 보냅니다.
- `wakeAt`이 되면 `advance`를 보냅니다. 시간 초과, 나간 사람의 차례, 라운드 사이의 진행이 여기에 해당합니다.
- 나가거나 `table:resign`으로 기권하면 워커가 그 자리를 대신 진행합니다. 한 편만 남으면 바로 끝납니다.

방 설정은 게임마다 `room.gameOptions`에 두며 값의 목록과 기본값은 `src/games/game-options.ts`에 있습니다. 워커는 시작할 때 규칙 설정을 다시 확인하므로 값을 바꾸면 해당 게임 서버의 `options`도 함께 수정합니다.

각 게임은 자체 `package.json`, lockfile, TypeScript 설정, `src/main.ts`, 테스트, Dockerfile, Compose, CI를 가집니다. 다른 프로젝트의 소스나 `node_modules`를 참조하지 않습니다. 체스는 킹을 실제로 포획할 때 승리합니다. 중앙 backend의 `src/testing/engines/`에 있는 게임 엔진은 테스트에서만 사용하며 운영 빌드에 포함하지 않습니다. 게임 규칙을 바꿀 때는 워커와 함께 수정합니다.

기존 단일 `game-server` 프로젝트는 실행·빌드 경로에서 제외했습니다. 이 작업 전의 커밋되지 않은 변경과 Git 이력은 작업 공간의 `_archive/game-server`에 보관합니다. 보관본은 실행하지 않으며 새 프로젝트나 배포 환경으로 복사할 필요가 없습니다. 원격 GitHub 저장소는 이 작업에서 생성·삭제·푸시하지 않습니다.

## 전체 실행

배포 컴퓨터에서도 다음 프로젝트를 형제 디렉터리로 준비합니다: `backend`, `gomoku-server`, `go-server`, `chess-server`, `janggi-server`, `othello-server`, `yacht-server`, `skullking-server`, `tichu-server`, `mahjong-server`, `yutnori-server`, `mighty-server`, `dixit-server`, `quoridor-server`.

1. `backend/.env.example`을 `.env`로 복사하고 MongoDB·JWT·Google 설정을 입력합니다.
2. `NATS_TOKEN`에 충분히 긴 임의 문자열을 설정합니다. JWT 비밀키와 다른 값을 사용합니다.
3. `backend`에서 아래 명령을 실행합니다. Compose가 각 프로젝트를 따로 빌드합니다.

```powershell
docker compose config --quiet
bash scripts/compose-build.sh up -d --build
docker compose ps
docker compose logs -f backend gomoku-server
```

MongoDB는 위 Compose에 포함되어 있지 않습니다. `.env`의 `MONGODB_URI`에는 backend 컨테이너에서 접근 가능한 MongoDB 주소를 넣습니다. `127.0.0.1`은 컨테이너 자신입니다. 앱 데이터베이스는 `MONGODB_DB_NAME`(기본값 `perabel`)으로 명시적으로 선택합니다. 기존 `test` 데이터는 자동 이전되지 않으므로 운영 전환 전에 백업하고 필요한 컬렉션을 별도로 이전해야 합니다.

중앙 서버는 컨테이너 3001 포트를 사용합니다. 기존 프록시 호환용으로 호스트 3002도 같은 중앙 서버에 연결됩니다. 새 프록시 설정에서는 `api.perabel.net`, `game.perabel.net` 모두 중앙 서버 3001로 전달합니다. 별도의 공개 게임 서버 포트는 없습니다.

`NEXT_PUBLIC_PERABEL_SERVER_URL`은 이름을 유지하지만 실제 대상은 중앙 backend입니다. 개발 기본값은 `http://localhost:3001`이며 운영의 기존 `https://game.perabel.net`도 사용할 수 있습니다. `AUTH_API_URL`은 기존대로 중앙 인증 API를 가리킵니다. 프론트의 방 이동·채팅·착수 이벤트 규격은 유지합니다.

## 로컬에서 개별 실행

Node.js 22.16 이상을 사용합니다. NATS와 MongoDB를 먼저 실행한 뒤 중앙 서버와 필요한 게임 서버를 실행하세요.

```powershell
# backend
npm ci
npm run build
npm run start:dev

# 별도 터미널: gomoku-server
npm ci
Copy-Item .env.example .env
# backend와 같은 NATS 주소와 토큰을 입력합니다.
npm run build
npm start
npm test
```

여러 게임 서버를 호스트에서 직접 실행할 때는 `.env`의 `HEALTH_PORT`를 각각 다르게 지정합니다. Docker에서는 각 컨테이너가 3010을 사용합니다.

## 다른 컴퓨터 및 개별 배포

각 게임 프로젝트의 `compose.yaml`로 그 게임만 배포할 수 있습니다. `.env`에는 컨테이너에서 접근 가능한 중앙 NATS 주소와 중앙 서버와 동일한 `NATS_TOKEN`을 넣습니다. MongoDB·Google·JWT 비밀키는 필요하지 않습니다.

```dotenv
NATS_SERVERS=nats://CENTRAL_PRIVATE_IP:4222
NATS_TOKEN=중앙과_같은_토큰
```

```powershell
# 예: 별도 컴퓨터의 go-server 디렉터리
# Set GAME_CORE_READ_TOKEN in the host environment before building.
docker compose up -d --build

# 아래 두 명령은 전체 스택을 관리하는 backend 디렉터리에서 실행
bash scripts/compose-build.sh up -d --build --no-deps gomoku-server
docker compose up -d --scale gomoku-server=3
```

중앙 Compose의 NATS는 기본적으로 호스트 `127.0.0.1:4222`에만 노출됩니다. 원격 게임 서버를 연결하려면 사설 네트워크로만 접근 가능한 바인딩과 방화벽을 구성하거나 TLS를 적용하세요. 중앙 Compose와 개별 Compose로 동일 게임을 의도치 않게 중복 실행하지 않도록 배포 방식을 선택합니다.

## 현재 상태 소유와 장애 처리

이번 변경은 기존 동작을 유지하는 **스냅샷 기반 게임 워커 구조**입니다. 앞서 제안한 게임 서버별 대국 상태 소유 방식까지 변경한 것은 아닙니다.

- 중앙 서버가 방·대국 스냅샷을 메모리에 보관하고, 게임 서버가 명령을 검증·계산해 새 스냅샷을 응답합니다.
- 중앙 서버는 방마다 요청 하나만 처리하고, 처리 중 채팅·프로필 외 상태가 달라졌으면 응답을 폐기합니다. 타임아웃이 난 응답도 나중에 반영하지 않습니다.
- 워커는 상태를 저장하지 않아 요청별로 같은 게임의 어떤 인스턴스가 처리해도 됩니다. 게임별 queue group이 하나의 인스턴스에 요청을 전달합니다.
- 장기 포진은 60초 안에 확정합니다. 시간이 지나면 고르지 않은 쪽에 기본 포진(마상 · 상마)을 적용해 대국을 시작합니다. 연결이 끊긴 참가자를 기다리는 동안에는 시간이 멈춥니다.
- 무승부를 요청한 사람은 자신이 한 수를 더 둔 뒤에 다시 요청할 수 있습니다.
- DB 오류처럼 일시적으로 로그인을 확인할 수 없을 때는 소켓을 끊지 않고 `{ success: false, retryable: true }`로 응답합니다. 로그인이 거절된 경우에만 `auth:expired`를 보냅니다.
- 워커 중단 시 해당 게임 요청은 실패하고 중앙 상태는 유지됩니다. 워커 복구 후 같은 대국을 계속할 수 있습니다.
- **중앙 서버는 현재 1개만 실행합니다. 중앙 서버 재시작 시 방·대국은 사라집니다.** 인증 데이터는 MongoDB에 저장합니다.
- 게임 서버가 대국 상태를 직접 소유하게 바꾸려면 대국별 서버 배정, 명령 순서·중복 처리, 재접속, 타이머, 상태 저장·복구를 함께 이전해야 합니다.

NATS 계약은 각 프로젝트의 `src/messaging/game-transport.ts`에 있으며 버전은 1입니다. subject는 `perabel.games.v1.<game>.command`, queue는 `perabel-<game>-workers`입니다. 계약 변경 시 중앙·게임 서버의 타입과 버전을 함께 갱신합니다.

참고: [NATS request/reply와 queue group](https://docs.nats.io/concepts/request-reply).

## 검증

각 프로젝트의 `npm test`는 빌드 후 게임 명령 검증을 실행합니다. 다음 통합 테스트는 실제 NATS와 독립 워커 2개를 사용해 시작·게임 동작·워커 종료 후 계속 진행·잘못된 요청 거절을 확인합니다.

```powershell
$env:NATS_TEST_SERVERS='nats://127.0.0.1:4222'
$env:NATS_TOKEN='설정한_토큰'
npm run test:nats
```

각 게임 프로젝트의 GitHub Actions는 단위 테스트, 실제 NATS 통합 테스트, 독립 Docker 빌드를 수행합니다. 게임 프로젝트를 원격 저장소에 올린 후 실행할 수 있습니다. backend의 배포 작업은 서버에 형제 프로젝트가 모두 있는지 먼저 확인합니다.

실제 전환 시에는 진행 중인 대국을 종료하고 기존 3001·3002 컨테이너와의 포트 충돌을 정리해야 합니다. 이 작업에서는 운영 컨테이너를 중단하거나 배포하지 않았습니다.

## 게임 서버 push 자동 배포

각 게임 저장소의 `master` 브랜치에 push하면 기존 CI 성공 후 해당 게임 서비스만 자동 갱신합니다. backend와 frontend는 각 저장소의 검사가 성공한 `master` 커밋을 배포합니다.

각 게임 저장소의 Actions Secrets에 `GCP_HOST`, `GCP_USER`, `GCP_SSH_KEY`를 설정합니다. 조직 Secrets를 공유한다면 backend와 모든 게임 저장소에 접근을 허용합니다. 모든 배포는 같은 VM 로그인 계정을 사용합니다.

| GitHub 저장소 | VM checkout 경로 | 중앙 Compose 서비스 |
| --- | --- | --- |
| `perabel-gomoku` | `~/gomoku-server` | `gomoku-server` |
| `perabel-go` | `~/go-server` | `go-server` |
| `perabel-chess` | `~/chess-server` | `chess-server` |
| `perabel-janggi` | `~/janggi-server` | `janggi-server` |
| `perabel-othello` | `~/othello-server` | `othello-server` |
| `perabel-yacht` | `~/yacht-server` | `yacht-server` |
| `perabel-skullking` | `~/skullking-server` | `skullking-server` |
| `perabel-tichu` | `~/tichu-server` | `tichu-server` |
| `perabel-mahjong` | `~/mahjong-server` | `mahjong-server` |
| `perabel-yutnori` | `~/yutnori-server` | `yutnori-server` |
| `perabel-mighty` | `~/mighty-server` | `mighty-server` |
| `perabel-dixit` | `~/dixit-server` | `dixit-server` |
| `perabel-quoridor` | `~/quoridor-server` | `quoridor-server` |

VM에는 최신 Docker Compose v2(`--wait` 지원), Git, `flock`이 필요합니다. `~/backend/.env`를 준비하고 중앙 NATS를 먼저 실행합니다. 비공개 저장소는 아래처럼 VM에서 접근 권한을 설정해 최초 clone합니다. 공개 저장소는 게임의 첫 자동 배포 때 clone할 수 있습니다.

```bash
# GCP VM의 Bash에서 실행합니다. GitHub 저장소를 읽을 권한이 필요합니다.
for game in gomoku go chess janggi othello yacht skullking tichu mahjong yutnori mighty dixit quoridor; do
  git clone "git@github.com:Perabel-hub/perabel-${game}.git" "${HOME}/${game}-server"
done
cd ~/backend
docker compose up -d nats
```

각 게임의 배포 스크립트는 `~/backend/docker-compose.yaml`과 `~/backend/.env`를 지정해 `bash scripts/compose-build.sh up -d --build --no-deps --wait`를 해당 서비스 하나에만 실행합니다. 게임별 standalone Compose는 자동 배포에서 사용하지 않습니다.

GitHub Actions의 동시 실행 제어는 저장소별로 적용되므로, backend와 게임 배포는 VM의 `~/.perabel-deploy.lock`을 추가로 공유합니다. backend의 잠금 추가 워크플로도 함께 push해야 교차 저장소 배포가 순서대로 실행됩니다.

뒤늦게 끝난 CI가 예전 커밋을 배포하지 않도록 원격 `master`의 최신 커밋과 검증한 SHA가 다르면 배포를 건너뜁니다. 수정된 원격 checkout은 덮어쓰지 않고 실패하며, 게임 컨테이너가 정상 상태가 되어야 배포가 성공합니다.

자세한 프로젝트별 설정은 각 게임의 `DEPLOYMENT.md`에 있습니다.
