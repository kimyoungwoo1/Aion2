# 낫미터기 동기화 테스트

기존 Worker와 D1에서 실행합니다. 일반 로그인 닉네임이 `NOTMETER_PILOT_NICKNAME`과 정확히 일치하고 관리자 인증을 통과한 세션에서만 `/admin.html`에 **낫미터기 동기화 테스트**가 표시됩니다. 기본 상태는 꺼짐입니다.

PC 스크립트는 체크한 항목에 해당하는 파일만 30초마다 확인합니다. 캐릭터는 한국 서버 ID와 이름으로 대조하고, 사이트에 등록된 본인 캐릭터의 값만 전송합니다. 미리보기는 별도 테스트 테이블에서 읽습니다. 성역은 게임의 수요일 05시(KST) 기준 주차를 사용하며 티켓 ID를 그대로 표시합니다.

## PowerShell에서 로컬 확인

Windows의 프로젝트 폴더에 있는 `.dev.vars`에 아래 항목을 추가하거나 값을 설정합니다. 로컬 테스트용 접속 코드와 관리자 비밀번호를 서로 다르게 지정하세요.

```dotenv
ACCESS_CODE=local-test-code
ADMIN_PASSWORD=local-admin-password
NOTMETER_PILOT_NICKNAME=내사이트닉네임
```

```powershell
npm.cmd ci
npx.cmd wrangler d1 migrations apply aion2-db --local
npx.cmd wrangler dev --local
```

빈 로컬 DB에서 `0018_homework_od_caps_membership_default.sql`이 `no such column: od1_membership`으로 멈추면, 저장소에 빠진 이전 마이그레이션의 두 열을 로컬 DB에 한 번 추가한 뒤 마이그레이션과 개발 서버를 다시 실행합니다.

```powershell
npx.cmd wrangler d1 execute aion2-db --local --command "ALTER TABLE homework_od_balances ADD COLUMN od1_updated_at INTEGER; ALTER TABLE homework_od_balances ADD COLUMN od1_membership INTEGER CHECK (od1_membership IS NULL OR od1_membership IN (0,1));"
npx.cmd wrangler d1 migrations apply aion2-db --local
npx.cmd wrangler dev --local
```

1. `http://localhost:8787/`에 설정한 닉네임으로 로그인하고 본인 캐릭터를 등록합니다.
2. 같은 브라우저에서 `http://localhost:8787/admin.html`을 열어 관리자 인증을 합니다.
3. **낫미터기 동기화 사용**과 원하는 항목을 체크하고 **설정 저장**을 누릅니다. **PC 연결 키 발급**을 눌러 키를 복사합니다. 키를 재발급하거나 연결 해제하면 기존 키가 만료됩니다.
4. 같은 프로젝트 폴더에서 PowerShell 창을 하나 더 열어 아래 명령을 실행합니다. 동기화 중에는 이 창을 열어 둡니다.

```powershell
$env:AION2_NOTMETER_TOKEN = Read-Host 'PC 연결 키'
try {
    node .\scripts\notmeter-sync.mjs http://localhost:8787
} finally {
    Remove-Item Env:AION2_NOTMETER_TOKEN -ErrorAction SilentlyContinue
}
```

5. **미리보기 새로고침**을 누릅니다. 동기화를 끄면 새 전송이 멈추고 미리보기에는 마지막 값이 남습니다. PC 스크립트는 Ctrl+C로 종료합니다.

## 운영 Worker에서 활성화

기존 Worker에 `0029_notmeter_pilot.sql`을 적용하고 코드를 배포한 뒤, Worker의 `NOTMETER_PILOT_NICKNAME` Secret을 본인 로그인 닉네임으로 설정합니다. 기존 `ADMIN_PASSWORD`를 사용합니다. PC 스크립트에는 개발 서버 주소 대신 운영 사이트의 HTTPS 주소를 지정합니다. 운영 활성화 전에는 위 로컬 절차로 확인할 수 있습니다.

## 운영 사이트의 숙제 TEST 탭

운영 사이트에 본인 닉네임으로 로그인한 다음 같은 브라우저에서 /admin.html 관리자 인증을 마치고 메인 화면으로 돌아오면 숙제 TEST 탭이 보입니다. 일반 사용자에게는 표시되지 않습니다. 실제 숙제 표와 같은 항목을 읽기 전용으로 조회하고 낫미터 관측값만 별도 테이블에서 덧씌워 표시합니다. 운영 숙제 수정·초기화 API는 호출하지 않습니다. 성역 ID 매핑과 자동 회복 계산은 아직 검증 전이므로 수신 원본을 표시합니다. PC 연결 키를 발급한 뒤 운영 주소로 스크립트를 실행하면 됩니다.
