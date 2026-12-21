import { EditionStatusBadge } from "@/components/books/out-of-print-badge";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/features/auth/authorization";
import { getBookDetail, getBookTitle, getManualBookCategories } from "@/features/books/queries";
import { addVolumeAction, deleteBookAction, deleteVolumeAction, deleteVolumesAction, updateBookAction, saveBookAction, updateVolumeAction, saveVolumeAction, enrichBookInfoAction } from "@/features/books/actions";
import { VolumeSelection } from "@/components/books/volume-selection";
import { BookForm } from "@/components/books/book-form";
import { VolumeAddTools } from "@/components/books/volume-add-tools";
import { VolumeDetailDialog } from "@/components/books/volume-detail-dialog";
import { VolumeForm } from "@/components/books/volume-form";
import { CoverImage } from "@/components/ui/cover-image";
import { FlashMessage } from "@/components/ui/flash-message";
import { formatWon } from "@/lib/format";
import { ExternalLink } from "@/components/ui/external-link";
import { getStockRefreshProgress } from "@/features/inventory/queries";
import { bookDetailHref, bookReturnTo, volumeListHref } from "@/features/books/navigation";
import { SearchForm } from "@/components/ui/search-form";
import { Pagination } from "@/components/ui/pagination";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id: rawId } = await params;
  const id = Number(rawId);
  const name = Number.isInteger(id) && id > 0 ? getBookTitle(user.id, id) : null;
  return { title: name ?? "책 상세" };
}

export default async function BookDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ message?: string; error?: string; returnTo?: string; volumeQ?: string; volumePage?: string }>;
}) {
  const user = await requireUser();
  const { id: rawId } = await params;
  const query = await searchParams;
  const origin = bookReturnTo(query.returnTo);
  const returnTo = origin === "/books" ? undefined : origin;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const book = getBookDetail(user.id, id, {
    query: typeof query.volumeQ === "string" ? query.volumeQ : "",
    page: Number(query.volumePage)
  });
  if (!book) notFound();
  const categories = getManualBookCategories();
  const { query: search, page, totalPages, totalCount } = book.volumePage;
  const location = { query: search, page };
  const deleteVolume = deleteVolumeAction.bind(null, location);
  const pageHref = (target: number) => `${volumeListHref(id, returnTo, { query: search, page: target })}#volumes-heading`;
  return (
    <div className="page">
      <div className="button-row"><Link className="button button-outline button-small" href={origin}>{returnTo ? "← 이전 목록" : "← 책장"}</Link></div>
      <FlashMessage message={query.message} error={query.error}/>
      <div className="book-detail-layout"><div className="book-detail-sidebar">
      <section className="panel book-hero">
        <div className="book-hero-cover"><CoverImage cover={book.cover} alt={book.name ?? "책"} className="h-full w-full object-cover"/></div>
        <div className="stack-md"><div><p className="eyebrow">Book detail</p><h1>{book.name ?? "제목 없음"}</h1><p className="page-subtitle book-author"><span className="muted">저자</span> <span>{book.author?.trim() || "미상"}</span></p></div><div className="button-row"><span className="chip">{book.type ?? "미분류"}</span><span className="chip">{book.volumeCount}권</span>{book.totalVolume && <span className="chip">총 권수 {book.totalVolume}</span>}</div>{book.description && <p className="muted">{book.description}</p>}</div>
        <VolumeDetailDialog title="책 정보 수정" triggerLabel="책 정보 수정" className="book-edit-dialog"><BookForm action={updateBookAction} saveAction={saveBookAction} deleteAction={deleteBookAction} enrichAction={enrichBookInfoAction} book={book} categories={categories} returnTo={returnTo}/></VolumeDetailDialog>
      </section>
      </div><section className="panel stack-md book-volumes-panel" aria-labelledby="volumes-heading">
        <div className="section-heading">
          <div><p className="eyebrow">Volumes</p><h2 id="volumes-heading">권 목록</h2></div>
          <span className="chip" role="status">{search && `검색 ${totalCount}권 / `}전체 {book.volumeCount}권</span>
        </div>
        <VolumeAddTools
          bookId={book.id}
          stockSearch={user.role === "ADMIN" ? { bookId: book.id, initial: getStockRefreshProgress(user.id) } : undefined}
          manual={<VolumeForm action={addVolumeAction} bookId={book.id} nextVolume={book.nextVolume} submitLabel="추가" returnTo={returnTo}/>}
        />
        <SearchForm className="volume-search" action={`/books/${id}`}>
          {returnTo && <input type="hidden" name="returnTo" value={returnTo}/>}
          <input key={search} className="input" type="search" name="volumeQ" aria-label="이 책에서 권 검색"
            placeholder="권차, 제목, 저자, ISBN" defaultValue={search} maxLength={200}/>
          <button className="button" type="submit">검색</button>
          {search && <Link className="text-link" href={`${bookDetailHref(id, returnTo)}#volumes-heading`}>초기화</Link>}
        </SearchForm>
        {totalPages > 1 && <Pagination page={page} totalPages={totalPages} href={pageHref} label="권 목록 상단 페이지"/>}
        {book.volumes.length ? <VolumeSelection key={book.volumes.map(volume => volume.id).join(",")} bookId={book.id} returnTo={returnTo}
          partial={book.volumes.length < book.volumeCount} deleteAction={deleteVolumesAction.bind(null, location)} items={book.volumes.map((volume) => {
          const title = `${volume.seq != null ? `${volume.seq}권 · ` : "외전 · "}${volume.name ?? "제목 없음"}`;
          const publicationDate = volume.pubDate?.trim().match(/^\d{4}-\d{2}-\d{2}(?=$|[T\s])/)?.[0];
          return { id: volume.id, name: volume.name ?? "제목 없음", content: <article className="volume-card" key={volume.id}>
            <div className="volume-cover-section">
              <div className="volume-cover"><CoverImage cover={volume.cover} alt={volume.name ?? "권"} className="h-full w-full object-cover"/></div>
              <ExternalLink className="text-link volume-product-link" href={volume.link}>상품 페이지 열기 ↗</ExternalLink>
            </div>
            <div className="stack-sm">
              <div className="volume-title"><h3>{title}</h3>
                <VolumeDetailDialog title={title}>
                  <VolumeForm action={updateVolumeAction} saveAction={saveVolumeAction} deleteAction={deleteVolume} bookId={book.id} volume={volume} bookType={book.type} categories={categories} returnTo={returnTo}/>
                </VolumeDetailDialog>
              </div>
              {(volume.isPurchased || volume.noNeedToBuy || volume.outOfPrint || volume.soldOut) && <div className="button-row">
                <EditionStatusBadge outOfPrint={volume.outOfPrint} soldOut={volume.soldOut}/>
                {volume.isPurchased && <span className="status-badge status-completed">구매 완료</span>}
                {volume.noNeedToBuy && <span className="status-badge">구매 불필요</span>}
              </div>}
              <div className="volume-meta"><span>{volume.author ?? "저자 미상"}</span>{volume.isbn13 && <span>ISBN {volume.isbn13}</span>}
                {publicationDate && <span>출간일 <time dateTime={publicationDate}>{publicationDate}</time></span>}
                <span>{volume.price ? formatWon(volume.price) : "가격 미등록"}</span><span>재고 {volume.stockCount}건</span>
                {volume.minStockPrice != null && <span>최저 {formatWon(volume.minStockPrice)}</span>}
              </div>
              {volume.description && <p className="muted small">{volume.description}</p>}
            </div>
          </article> };
        })}/> : <div className="empty">{search ? "검색 결과가 없습니다." : "등록된 권이 없습니다."}</div>}
        {totalPages > 1 && <Pagination page={page} totalPages={totalPages} href={pageHref} label="권 목록 하단 페이지"/>}
      </section>
      </div>
    </div>
  );
}
