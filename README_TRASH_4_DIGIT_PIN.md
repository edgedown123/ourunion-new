# 휴지통 숫자 4자리 비밀번호 업데이트 (2026-12-30)

기존 14일 휴지통이 운영 중인 사이트를 대상으로 하는 후속 업데이트입니다.
게시물·휴지통 데이터·14일 예약 작업·배차표 정책은 변경하지 않습니다.

## 적용 순서
1. Supabase SQL Editor → New query → **sql/005_trash_pin_guard.sql** 전체 붙여넣기 → Run. 성공 확인. 004번 SQL은 이미 적용했으므로 다시 실행하지 않아도 됩니다.
2. 기존 Vercel Environment Variables → TRASH_ADMIN_PASSWORD 오른쪽 ⋯ → Edit(또는 Update) → 새로운 숫자 4자리 비밀번호 저장. 기존 항목을 변경하는 것이며 새 항목을 생성하지 않습니다. Secret 및 Production 유지. 비밀번호를 채팅에 노출하지 마세요. 0000/1234/생년월일처럼 쉽게 추측할 수 있는 숫자는 피하세요. 선행 0은 문자열로 유지됩니다.
3. 바로 Redeploy하지 말고 기존 GitHub 저장소에 이 ZIP 압축을 푼 전체 파일을 업로드하고 Commit. 자동 Production 배포가 Ready인지 확인. 기존 코드는 4자리 암호를 지원하지 않으므로 배포 전 짧은 시간 휴지통 접근이 제한될 수 있습니다. 일반 게시물 작성/삭제에는 영향 없습니다.
4. 데스크톱과 모바일에서 새 비밀번호로 휴지통 진입 및 테스트 글 복구 확인. 기존 14일 테스트 게시물은 그대로 두세요.

## 보호 기능
- 모든 IP, 장치, 서버 인스턴스에 공통으로 적용되는 서버 측 실패 카운터 (Supabase 테이블 1행).
- 연속 실패 5회: 15분 잠금. 누적 10회: 1시간. 누적 15회 및 이후 5회마다: 24시간 잠금. 정상 인증이 성공하거나 48시간 동안 실패가 없으면 누적 실패가 초기화됩니다.
- 잠금 기간 중에는 올바른 비밀번호로도 들어갈 수 없습니다. 공격자가 잠금을 유발할 수 있으므로 긴 비밀번호보다 안전하지 않습니다.
- 기존 16자리 이상 암호도 서버에서 허용하여 필요시 Vercel 설정 변경+재배포로 되돌릴 수 있습니다.
- 잠금 해제가 꼭 필요한 경우 본인만 접근할 수 있는 Supabase SQL Editor에서 아래를 실행하면 카운터 초기화가 가능합니다. 반복 공격 중이라면 긴 비밀번호로 되돌리세요.

```sql
update public.trash_pin_attempt_guard
set failures = 0, locked_until = null, last_failure_at = null
where singleton = true;
```

- 새 SQL 적용 전 새 사이트를 배포하면 휴지통 인증이 차단됩니다(게시물 삭제 및 14일 자동삭제는 유지).
- 기존 관리자 로그인 및 Storage 권한은 변경하지 않습니다.

## 확인용 읽기 전용 SQL
```sql
select failures, locked_until, last_failure_at
from public.trash_pin_attempt_guard;
```
