# Bookshelf

도서·권 관리, 알라딘 검색·등록, 중고 재고 조회를 제공하는 책장입니다. Next.js·React·TypeScript·Drizzle·SQLite를 사용합니다.

**4.7.2-canary.1** · [Windows 원클릭 설치](#windows-원클릭-설치)

절판·품절 도서의 판매자 중고 매물을 조회하고 장바구니에 담을 수 있습니다. 재고 금액 비교에서 알라딘 지점과 판매자 중고를 탭으로 나누어 볼 수 있습니다.

## 주요 기능

npm 설치·실행은 [@trstyq/bookshelf 사용 방법](npm/README.md)을 참고하세요.

- 계정별 도서·권 관리, 카테고리, 표지 업로드, 구매 여부 및 외전 관리
- 책장 일반 검색과 개별 권 상세 검색, 책 상세에서 권차·제목·저자·ISBN 검색 및 10권씩 보기
- 알라딘 검색과 여러 페이지 선택 등록, 기존 책에 권 추가, 빈 저자·설명·구매 링크 보강
- 소장 도서 선택 차단, 직접 체크 순서 또는 출간일·제목 숫자 순서에 따른 권차 부여
- 워커 기반 중고 재고 갱신, 일시중지·재개, 지점별·판매자별 가격 비교
- 작업 기록별 실패 상세·일괄 재시도·CSV/JSON 다운로드
- 재고 갱신 요청 즉시 대상 재고 초기화, 검색/도서 추가 요청 quota 분리
- 프로필에 저장한 알라딘 쿠키로 상품 검색·재고 조회
- Excel 및 표지 ZIP 백업·복원, 기존 Java 데이터 이전, PC·모바일 화면

## Windows 원클릭 설치

1. [Bookshelf.bat](bin/Bookshelf.bat)을 **Download raw file**로 저장한 뒤 더블클릭합니다. 처음에는 인터넷 연결이 필요합니다. Node.js 22 이상과 npm이 없으면 Windows 패키지 관리자(`winget`)로 Node.js LTS 설치를 시도합니다. 설치가 중단되면 [Node.js LTS](https://nodejs.org/en/download)를 설치하고 BAT를 다시 엽니다.
2. 브라우저가 열리면 첫 관리자 계정을 만듭니다. 브라우저가 열리지 않으면 [가입 화면](http://127.0.0.1:25647/signup)에 접속합니다. 신규 설치에서는 첫 계정을 만든 뒤 창에서 `Ctrl+C`로 종료하고 같은 BAT를 다시 실행하면 회원가입이 닫힙니다.
3. 이후에도 같은 BAT를 더블클릭합니다. 실행 중에는 창을 열어 둡니다. [내 책장](http://127.0.0.1:25647)은 이 PC에서만 접속할 수 있습니다.

프로그램은 `%LOCALAPPDATA%\Bookshelf\app`, 책장 데이터는 기본적으로 `%USERPROFILE%\Bookshelf\data`에 저장합니다. 기존 `%USERPROFILE%\Bookshelf\.env`와 데이터는 덮어쓰지 않습니다. 다른 위치의 기존 책장은 실행 전에 해당 폴더의 `.env`에 `BOOKSHELF_DATA_DIR`을 절대 경로로 지정하세요.

BAT는 npm에 공개된 최신 4.7.x를 처음 한 번 설치합니다. 업데이트하려면 서버를 종료하고 데이터를 백업한 후 BAT가 있는 폴더에서 PowerShell로 `.\Bookshelf.bat update`를 실행하세요.

## 로컬 실행

Node.js 22 이상이 필요합니다. 기존 설정이 없다면 `.env.example`을 `.env`로 복사합니다. SQLite 네이티브 모듈을 직접 빌드하는 환경에는 Python 3·make·g++도 필요합니다.

```bash
npm ci
npm run dev:all
```

`http://localhost:25647`에서 접속합니다. 웹·워커가 함께 실행되며 코드 변경을 감지합니다. `Ctrl+C`로 함께 종료하고, 포트는 `PORT=25649 npm run dev:all`처럼 바꿉니다. 개별 실행은 `npm run dev`와 `npm run worker:dev`입니다.

신규 설치는 `.env`에 `REGISTRATION=true`를 설정하고 `/signup`에서 첫 관리자 계정을 만든 뒤 `false`로 되돌립니다. 기존 설치는 원래 계정과 설정을 사용합니다. 예전 `next/` 디렉터리에서 실행하던 설치는 [데이터 이동 절차](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/ONE_CLICK_MIGRATION.md#이전-완료한-로컬-실행)를 먼저 따릅니다.

프로덕션 실행은 빌드 후 웹·워커를 각각 시작합니다.

```bash
npm run build
npm run start
# 다른 터미널에서
npm run worker
```

Linux에서 터미널을 닫아도 계속 실행하려면 시작·종료 스크립트를 사용합니다. Bash와 `flock`(util-linux)이 필요하며, 웹과 워커를 함께 관리합니다.

```bash
npm run build       # 최초 실행 또는 코드 변경 후
./start.sh          # 백그라운드 시작 또는 재시작 (npm run start:bg)
./stop.sh           # 웹·워커 종료 (npm run stop:bg)
npm run status:bg   # 실행 상태
tail -f .bookshelf.log
```

개발 모드는 `./start.sh --dev`, 포트 변경은 `PORT=25649 ./start.sh`로 실행합니다. 이미 이 스크립트로 시작한 웹과 워커가 있으면 둘 다 종료한 뒤 지정한 모드와 포트로 다시 시작합니다. 15초 안에 종료되지 않으면 재시작을 중단합니다. 개발 모드도 `./stop.sh`로 종료합니다. PID는 `.bookshelf.pid`, 누적 로그는 `.bookshelf.log`에 저장합니다. 시작 명령은 초기 프로세스 실패를 확인하며, 서비스 준비 여부는 로그와 `/api/health`에서 확인합니다. 재부팅 후 자동 시작은 설정하지 않습니다.

웹·워커·DB CLI는 루트 `.env`와 동일한 데이터 경로를 사용합니다. 운영 HTTPS 프록시는 `X-Forwarded-Proto`를 전달하며, 필요하면 `BOOKSHELF_COOKIE_SECURE=true` 또는 내부 HTTP의 `false`를 지정합니다. 개발 프록시는 `next.config.ts`의 `allowedDevOrigins`와 WebSocket 전달 설정을 맞춥니다. Nginx Proxy Manager에서는 `Websockets Support`를 켭니다.

## Docker

### Docker Hub에서 canary 설치

새로 설치할 때는 [compose.canary.yaml](compose.canary.yaml)을 빈 디렉터리에 저장합니다. Docker가 같은 태그에서 Linux AMD64 또는 ARM64 이미지를 선택합니다. 웹은 서버 내부의 127.0.0.1:25647에서만 열립니다.

```bash
docker compose -f compose.canary.yaml pull
REGISTRATION=true docker compose -f compose.canary.yaml up -d
```

서버에서 `http://127.0.0.1:25647/signup`을 열어 첫 관리자 계정을 만듭니다. 원격 서버라면 SSH 포트 전달을 사용합니다. 아래 명령으로 가입을 닫은 뒤 시크릿 창에서 가입이 거부되는지 확인합니다.

```bash
REGISTRATION=false docker compose -f compose.canary.yaml up -d
docker compose -f compose.canary.yaml ps
```

웹과 워커는 같은 Docker 볼륨을 사용합니다. 프로젝트 디렉터리를 바꾸면 다른 볼륨으로 시작할 수 있습니다. `down -v`는 데이터를 삭제합니다. 기존 설치를 옮길 때는 먼저 데이터와 쿠키 암호화 키를 백업합니다.

[Docker canary 워크플로](.github/workflows/docker-canary.yml)는 GitHub 호스팅 x64와 [책장 전용 OCI ARM64 러너](ops/oci-runner/README.md)를 사용합니다. 배포 담당자는 같은 PR 커밋의 AMD64와 ARM64 테스트가 모두 통과했는지 확인합니다. 해당 커밋을 체크아웃하고 신뢰할 수 있는 실행의 두 아티팩트를 내려받아 압축을 푼 뒤 각 tar.gz 파일을 `docker load -i`로 불러옵니다. [수동 배포 스크립트](scripts/publish-docker-canary.sh)는 이미지의 CPU, Git 커밋, 버전을 확인한 다음 아키텍처별 이미지를 올리고 버전 태그와 `canary`를 하나의 멀티 플랫폼 이미지로 연결합니다. PR 테스트에서는 Docker Hub에 쓰지 않습니다.

### 직접 빌드 및 기존 설치

직접 빌드하는 신규 설치는 다음과 같습니다.

```bash
docker compose up -d --build
```

기존 `Bookshelf-next`·`Bookshelf` 볼륨을 사용하는 설치는 [발행용 Compose](docker-compose.release.yml)를 사용합니다. 기본 이미지는 `trstyq/bookshelf:4.7.1`입니다. 다른 버전을 선택하려면 `.env`의 `BOOKSHELF_IMAGE`를 지정합니다.

업데이트할 때 웹·워커를 먼저 종료하고 기존 볼륨 이름을 확인합니다. `.env`와 DB·표지·쿠키 암호화 키를 포함한 데이터 디렉터리를 백업한 뒤 웹과 워커를 함께 4.7.1로 교체합니다. 4.7.0과 같은 DB 스키마 18을 사용합니다. 4.6.0에서 업데이트하면 스키마가 17에서 18로 자동 갱신됩니다. 기존 절판 상태는 유지됩니다. 재고를 다시 갱신하면 일반 품절 도서의 상태와 판매자 매물도 표시됩니다. 일시품절 도서는 판매자 조회에서 제외합니다.

```bash
docker compose -f docker-compose.release.yml pull
docker compose -f docker-compose.release.yml up -d
```

- 새 데이터 볼륨은 `BOOKSHELF_DATA_VOLUME` → 기존 `BOOKSHELF_NEXT_VOLUME` → `Bookshelf-next` 순서로 선택합니다. Java 원본 볼륨은 `BOOKSHELF_LEGACY_VOLUME`이며 기본값은 `Bookshelf`입니다.
- 웹·워커는 같은 로컬 `/data` 볼륨을 공유하며 UID/GID `1001:1001`로 실행합니다. 웹의 Java 원본 경로는 `/data/legacy`입니다. 기존 데이터 대신 새 빈 볼륨을 만들지 않습니다.
- 일회성 `permissions` 서비스만 root로 실행해 기존 볼륨의 소유권을 맞춥니다. 심볼릭 링크 대상은 따라가지 않습니다.
- 컨테이너 웹 포트는 `25647`, 호스트 포트는 `SERVER_PORT`로 지정합니다. 이미지나 볼륨 설정을 바꾼 뒤에는 컨테이너를 재생성합니다.

Java에서 아직 이전하지 않았다면 [ca2 이전용 이미지와 안내](https://github.com/ts2580/library/releases/tag/v3.0.0-ca2)를 먼저 사용합니다. 현재 앱은 Java·Gradle·이전용 실행기를 포함하지 않습니다. 기존 설치의 상세 경로·원본 정리·호환 안내는 [이전·전환 문서](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/ONE_CLICK_MIGRATION.md)에 있습니다.

## 알라딘 계정 연동

1. 본인 브라우저에서 `www.aladin.co.kr`에 로그인합니다. 개발자 도구의 **네트워크(Network)** 탭을 연 상태에서 페이지를 새로고침하고, 알라딘 문서 요청의 **요청 헤더(Request Headers) → Cookie** 값을 복사합니다.
2. Bookshelf의 **프로필 → 알라딘 계정 연동 → 알라딘 쿠키**에 붙여넣습니다. 입력 형식은 한 줄짜리 Cookie 헤더 값(예: `name=value; pref="compact"`) 또는 **Netscape HTTP Cookie File** 형식의 `cookies.txt` 원문입니다. JSON 내보내기는 지원하지 않습니다.
3. **쿠키 저장**을 누르고 **쿠키가 저장되어 있습니다.** 표시를 확인합니다. 앱이 알라딘 로그인 상태를 확인한 뒤 계정별로 암호화해 저장합니다. 웹과 워커는 같은 데이터 경로에서 쿠키와 암호화 키를 읽습니다.
4. 로그인한 계정으로 상품을 검색할 수 있습니다. 관리자는 **지점 재고**에서 권별·지점별 최저가를 확인할 수 있습니다. 한 카드에 매물이 여러 개면 **구매** 또는 **장바구니 담기**를 눌러 등급과 가격을 확인하고 한 매물을 선택합니다. 같은 등급의 매물도 상품번호로 구분합니다.

워커는 쿠키를 저장하거나 교체한 뒤 한 시간이 지나면 해당 계정의 쿠키로 알라딘 메인 페이지를 조회하고, 이후 한 시간 간격으로 조회합니다. 쿠키를 삭제하면 정기 조회도 중단됩니다.

로그인이 만료되면 새 쿠키를 같은 입력란에 붙여넣고 **쿠키 교체**를 누릅니다. 일시중지된 갱신은 **지점 재고**에서 재개합니다. 연동을 해제하려면 프로필에서 **쿠키 삭제**를 누릅니다. 데이터를 옮길 때는 DB와 같은 데이터 디렉터리의 `.aladin-worker-cookie.key`도 함께 보관하세요.

### 기존 전용 브라우저 설치에서 전환

이전 Docker 오버레이를 사용했다면 업데이트 전에 기존 Compose 프로젝트 디렉터리에서 아래 명령으로 브라우저 컨테이너를 중지하고 제거합니다. 발행용 Compose를 사용한 설치는 첫 번째 파일 이름을 `docker-compose.release.yml`로 바꾸고, 프로젝트 이름을 따로 지정했다면 기존 `-p` 값도 사용하세요.

```bash
docker compose -f docker-compose.yml -f docker-compose.aladin.yml rm --stop --force aladin-browser
```

이미 업데이트했다면 `docker ps -a --filter label=com.docker.compose.service=aladin-browser`로 목록을 확인한 뒤 해당 프로젝트의 컨테이너 ID로 `docker rm -f <컨테이너ID>`를 실행합니다. 기존 리버스 프록시에서 `/aladin-browser/` 경로와 연결된 WebSocket 전달 규칙을 삭제하고 설정을 다시 적용합니다. 로컬에서 전용 브라우저를 실행 중이면 기존 실행 세션을 종료한 뒤 `npm run dev:all`로 웹과 워커를 시작합니다.

## 알라딘 운영

4.0.0부터 알라딘 공개 검색·상품 상세·전체 중고 목록의 HTML을 읽습니다. 기존 `ALADIN_TTB_KEY`는 사용하지 않으며 `ALADIN_MIN_REQUEST_INTERVAL_MS` 대신 다음 설정을 사용합니다.

```dotenv
ALADIN_PAGE_INTERVAL_MS=1000
ALADIN_MAX_ATTEMPTS=3
ALADIN_INITIAL_BACKOFF_MS=2000
ALADIN_MAX_BACKOFF_MS=30000
```

지점 재고 화면에 워커의 마지막 신호 시각과 내 작업의 최장 대기 시간이 표시됩니다. 워커는 재고를 최대 10권씩 병렬 조회하고, 묶음 사이에 대기 중인 표지 ZIP 복원 한 건과 책 한 종의 정보 보강을 처리합니다. 웹·워커 HTTP 동시 요청 한도 10건 중 8건은 재고 검색에, 2건은 알라딘 검색·책 추가·장바구니에 배정합니다. DB당 워커는 하나만 실행하고 웹·워커가 같은 호스트의 로컬 데이터 경로를 공유해야 합니다. 실행 중 SQLite 게이트 파일을 삭제하지 않습니다.

재고 갱신 시 알라딘 새상품 정가에 표시된 **절판**과 **품절**을 구분해 저장합니다. 지점 재고의 **절판·품절 도서** 목록에는 중고 매물이 없는 권도 표시합니다. ISBN 단건 조회는 결과만 표시합니다.

전체 중고 목록에서 **알라딘 직배송·이 광활한 우주점**의 온라인 판매 상품을 수집합니다. 이번 조회에서 절판 또는 품절이 확인된 권은 **판매자 중고**(개인·전문 판매자)도 함께 수집합니다. 일시품절은 판매자 조회에서 제외합니다. 재고 금액 비교의 **알라딘 지점**과 **판매자 중고** 탭에서 각각의 합계를 확인할 수 있습니다. 방문 구매 전용 재고·매장 실물 부수는 포함하지 않습니다. 지점별·판매자별 가격 합계에는 권마다 가장 저렴한 매물 한 건을 반영하며 배송비는 제외합니다. 이전 버전이 한 매물만 저장했던 권은 재고를 다시 조회하면 현재 검색되는 매물이 채워집니다.

프로필에 알라딘 로그인 쿠키를 저장하면 재고 목록과 판매자 상세 화면에서 판매자 중고도 **장바구니 담기**로 바로 담을 수 있습니다. 매물이 여러 개면 한 건을 선택합니다. 담기 전에 상품번호와 판매자, 가격, 등급을 다시 확인합니다. 판매자별 배송비와 최소 주문 금액은 구매 링크에서 확인하세요.

갱신 요청을 받으면 전체·책별·선택 대상의 기존 재고를 즉시 지웁니다. 성공한 조회는 새 결과를 저장하며 실패는 조회 작업의 기록에 연결됩니다. **지점 재고**에서 작업을 일시중지·재개하고, **재고 → 갱신 로그 → 작업 기록**의 상세에서 오류를 확인해 일괄 재시도하거나 CSV·JSON으로 내려받을 수 있습니다. 완료·실패·취소된 작업의 상세에서 **작업 기록 삭제**를 누르면 해당 기록과 오류 내역이 삭제됩니다. 미해결 권은 지점 재고에서 계속 재시도할 수 있습니다. 오류 안내는 로그인할 때 한 번만 표시됩니다.

재고 상품번호와 ISBN 대응은 확인 뒤 DB에 저장하며, 재고 목록은 검색마다 새로 읽습니다. 로그인이 필요한 상품은 프로필에 알라딘 쿠키를 저장한 뒤 다시 조회할 수 있습니다. 지원 옵션과 외부 페이지의 한계는 [4.0.0 변경 내용](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/RELEASE_4.0.0.md)을 참고하세요.

## 데이터와 검증

로컬 데이터 루트는 `data/`, Docker 내부는 `/data`입니다. DB·표지·업로드·백업·`active-migration.json`을 함께 유지합니다. 이전 기록이 있으면 같은 루트의 `migrations/handover-*`를 사용합니다. 앱 시작 시 백업을 만든 뒤 기존 스키마를 순차 갱신합니다. 스키마 15부터 계정별 메인 페이지 조회 시각을 저장하며, 스키마 16에서 기존 재고를 보존하면서 같은 권·지점에 여러 매물을 저장할 수 있도록 이전합니다.

```bash
npm run verify:source
npm run build
npm run test:e2e
BOOKSHELF_E2E_SIGNUP=true npm run test:e2e
npm run db:verify
```

단위·통합·Playwright 검사는 임시 DB·계정과 알라딘 HTML fixture를 사용합니다. Playwright는 `25648` 웹과 별도 워커를 시작합니다. `db:verify`는 설정된 실제 DB를 대상으로 bootstrap과 무결성 검사를 수행합니다.

```bash
docker build -t bookshelf:4.7.2-canary.1-local .
npm run test:docker -- bookshelf:4.7.2-canary.1-local
CLEANUP_DOCKER_IMAGE=bookshelf:4.7.2-canary.1-local npm run test:cleanup:docker
```

Docker 검사는 격리된 컨테이너·볼륨을 사용합니다. 관리자 원본 정리 API, 데이터·백업 보존과 인증된 표지 접근도 검증합니다.

[아키텍처](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/ARCHITECTURE.md) · [기존 기능 대조](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/FEATURE_PARITY_AUDIT.md) · [4.0.0 전환 기록](https://github.com/ts2580/library/blob/v4.4.0-rc.2/docs/WORKLOG_4.0.0.md)

애플리케이션은 `app/`·`components/`·`features/`·`db/`·`lib/`·`worker/`, 검증 도구는 `scripts/`·`tests/`에 있습니다. Server Component는 queries를 직접 호출하며 Route Handler는 브라우저 HTTP 요청과 파일 전송을 처리합니다. 기존 BCrypt·레거시 SHA-256 로그인 및 Excel·표지 ZIP 호환은 유지합니다.
