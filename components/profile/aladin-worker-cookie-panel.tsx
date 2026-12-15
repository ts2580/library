import { hasWorkerCookie } from "@/features/aladin/worker-cookie";
import { changeWorkerCookieAction } from "@/features/profile/actions";
import { SubmitButton } from "@/components/ui/submit-button";

export function AladinWorkerCookiePanel({ ownerId }: { ownerId: number }) {
  const saved = hasWorkerCookie(ownerId);
  return <section className="panel stack-md">
    <h2>알라딘 계정 연동</h2>
    <p role="status">{saved ? "쿠키가 저장되어 있습니다." : "저장된 쿠키가 없습니다."}</p>
    <div className="field">
      <label htmlFor="aladin-worker-cookie">알라딘 쿠키</label>
      <textarea id="aladin-worker-cookie" form="save-worker-cookie" name="cookie" className="textarea" rows={3} required
        maxLength={32768} autoComplete="off" spellCheck={false} aria-describedby="worker-cookie-help"/>
      <p id="worker-cookie-help" className="muted">본인 알라딘 계정의 Cookie 헤더 값이나 cookies.txt 내용을 붙여넣으세요. 저장할 때 로그인 상태를 확인합니다. 상품 검색, 재고 조회, 장바구니 담기에 사용합니다.</p>
    </div>
    <div className={saved ? "profile-cookie-actions" : undefined}>
      <form id="save-worker-cookie" action={changeWorkerCookieAction} className="grid">
        <input type="hidden" name="operation" value="save"/>
        <SubmitButton pendingLabel="저장 중">{saved ? "쿠키 교체" : "쿠키 저장"}</SubmitButton>
      </form>
      {saved && <form action={changeWorkerCookieAction}>
        <input type="hidden" name="operation" value="delete"/>
        <SubmitButton pendingLabel="삭제 중" className="button secondary">쿠키 삭제</SubmitButton>
      </form>}
    </div>
  </section>;
}
