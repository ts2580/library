import { describe, expect, it } from "vitest";
import { stockIdentity, uniqueStocks } from "@/features/inventory/stock-identity";
import type { AladinBranchStock } from "@/features/aladin/types";

const stock: AladinBranchStock = { branch: "SEOUL", branchName: "서울점", grade: "상", price: "4,000", title: "책",
  bookLink: "https://www.aladin.co.kr/list", purchaseLink: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=1" };
describe("stock identity", () => {
  it("uses the source offer id even if its price, title or grade changes", () => {
    expect(stockIdentity(1, stock)).toBe(stockIdentity(1, { ...stock, price: "9,000", title: "변경", grade: "최상", branchName: "서울" }));
    expect(stockIdentity(1, stock)).toBe(stockIdentity(1, { ...stock, branch: " SEOUL " }));
  });
  it("separates volumes and branches", () => {
    const key = stockIdentity(1, stock);
    expect(stockIdentity(2, stock)).not.toBe(key);
    expect(stockIdentity(1, { ...stock, branch: "BUSAN" })).not.toBe(key);
  });
  it("keeps each grade in a branch summary and every distinct product at the same grade", () => {
    const summary = { ...stock, purchaseLink: stock.bookLink };
    expect(uniqueStocks(1, [summary, { ...summary, price: "9,000" }, { ...summary, price: null }])).toEqual([summary]);
    expect(uniqueStocks(1, [{ ...summary, price: null }, summary])).toEqual([summary]);
    const lowerGrade = { ...summary, grade: "중" };
    const another = { ...stock, purchaseLink: "/shop/wproduct.aspx?ItemId=2" };
    expect(uniqueStocks(1, [summary, lowerGrade])).toEqual([summary, lowerGrade]);
    expect(uniqueStocks(1, [stock, another, { ...stock, purchaseLink: "/shop/wproduct.aspx?ItemId=1" }])).toEqual([stock, another]);
  });
});
