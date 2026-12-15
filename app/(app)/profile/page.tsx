import { AladinWorkerCookiePanel } from "@/components/profile/aladin-worker-cookie-panel";
import { requireUser } from "@/features/auth/authorization";
import { changePasswordAction } from "@/features/profile/actions";
import { BackupPanel } from "@/components/profile/backup-panel";
import { FlashMessage } from "@/components/ui/flash-message";
import { SubmitButton } from "@/components/ui/submit-button";
import { CategoryPanel } from "@/components/profile/category-panel";

export const metadata = { title: "프로필" };
export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ message?: string; error?: string }> }) {
  const user = await requireUser();
  const query = await searchParams;
  return <div className="page">
    <header className="page-header">
      <div>
        <p className="eyebrow">Account</p>
        <h1 className="page-title">프로필</h1>
        <p className="page-subtitle">계정 정보와 개인 백업을 관리합니다.</p>
      </div>
      <span className="status-badge">{user.role}</span>
    </header>
    <FlashMessage message={query.message} error={query.error}/>
    <section className="panel profile-identity">
      <div className="profile-avatar">{(user.name ?? user.username).slice(0,1).toUpperCase()}</div>
      <div>
        <h2>{user.name ?? user.username}</h2>
        <p className="muted">@{user.username}{user.email ? ` · ${user.email}` : ""}</p>
      </div>
    </section>
    <div className="profile-content">
      <div className="profile-grid">
        <section className="panel stack-md">
          <div><p className="eyebrow">Security</p><h2>비밀번호 변경</h2></div>
          <form action={changePasswordAction} className="stack-md">
            <div className="field"><label htmlFor="currentPassword">현재 비밀번호</label><input className="input" id="currentPassword" name="currentPassword" type="password" required/></div>
            <div className="field"><label htmlFor="newPassword">새 비밀번호</label><input className="input" id="newPassword" name="newPassword" type="password" minLength={8} required/></div>
            <div className="field"><label htmlFor="confirmPassword">새 비밀번호 확인</label><input className="input" id="confirmPassword" name="confirmPassword" type="password" minLength={8} required/></div>
            <SubmitButton pendingLabel="변경 중">비밀번호 변경</SubmitButton>
          </form>
        </section>
        <CategoryPanel canDelete={user.role === "ADMIN"}/>
      </div>
      <div className="profile-tools">
        <AladinWorkerCookiePanel ownerId={user.id}/>
        <BackupPanel/>
      </div>
    </div>
  </div>;
}
