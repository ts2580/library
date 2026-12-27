# 책장 ARM64 빌드 러너

`ts2580/library`의 Docker canary 워크플로에서 x64 작업은 GitHub 호스팅 Ubuntu로, ARM64 작업은 `bookshelf-oci-arm64`로 보낸다. 이 디렉터리는 빌드 서버용이다. 책장 사용자는 저장소 루트의 `compose.canary.yaml`만 사용한다.

## 최초 등록

공개 저장소이므로 먼저 Actions 설정에서 모든 외부 기여자의 포크 PR 실행에 승인을 요구한다. PR의 워크플로 자체도 변경될 수 있으므로 승인 전 전체 변경 내용을 검토한다. 같은 저장소 브랜치에는 신뢰하는 사용자만 푸시할 수 있게 한다.

ARM64 호스트에서 이 디렉터리의 파일을 `~/compose/bookshelf-runner`에 복사하고 다음 명령을 실행한다.

```sh
cd ~/compose/bookshelf-runner
docker compose build runner
docker compose up -d --wait dind
```

관리자 PC에서 아래 명령을 실행한다. `bookshelf-host`는 ARM64 서버의 SSH 별칭으로 바꾼다. 일회성 등록 토큰만 표준 입력으로 전달한다.

```sh
gh api -X POST repos/ts2580/library/actions/runners/registration-token --jq .token |
  ssh bookshelf-host 'cd ~/compose/bookshelf-runner && docker compose run --rm --no-deps -T --entrypoint register-bookshelf runner'
ssh bookshelf-host 'cd ~/compose/bookshelf-runner && docker compose up -d --wait runner'
gh api repos/ts2580/library/actions/runners --jq '.runners[] | [.name, .status, .busy]'
```

## 운영

- 러너와 DinD가 네트워크를 공유하므로 테스트는 내부 Docker가 게시한 루프백 포트에 연결할 수 있다. 호스트 소켓, 호스트 네트워크, Docker Hub 인증정보는 연결하지 않는다.
- DinD는 privileged 권한을 쓰므로 신뢰할 수 없는 코드를 실행하면 호스트에도 위험이 있다. [GitHub 자체 호스팅 러너 보안 지침](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)을 따른다.
- `home` 볼륨에는 GitHub 러너 등록 정보와 작업 디렉터리가 있다. 재시작할 때는 `docker compose down && docker compose up -d --wait`를 사용하고 볼륨을 보존한다.
- 디스크 사용량은 `docker compose exec runner docker system df`로 확인한다. 빌드 캐시는 이 프로젝트의 `engine` 볼륨에 저장된다. 호스트의 다른 프로젝트와 공유하지 않는다.
- 폐기할 때는 작업이 끝난 뒤 서비스를 내리고 GitHub 저장소의 Settings → Actions → Runners에서 해당 러너 등록을 삭제한다.
