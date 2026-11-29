"use client";

import { useRef, useState } from "react";
import type { CartSelection } from "@/features/inventory/types";

export function CartButton({ selection }: { selection: CartSelection }) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [message, setMessage] = useState("");
  async function add() {
    if (inFlight.current || complete) return;
    inFlight.current = true;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/inventory/cart", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(selection)
      });
      const result = await response.json();
      if (response.ok && (result.status === "added" || result.status === "exists")) {
        setComplete(true);
        setMessage(result.status === "exists" ? "이미 장바구니에 있습니다." : "알라딘 장바구니에 한 권 담았습니다.");
      } else {
        setMessage(result.message || "담기 결과를 확인하지 못했습니다. 알라딘 장바구니를 확인해 주세요.");
      }
    } catch {
      setMessage("담기 결과를 확인하지 못했습니다. 알라딘 장바구니를 확인해 주세요.");
    } finally {
      setPending(false);
      inFlight.current = false;
    }
  }
  return <div className="stack-xs">
    <button type="button" onClick={add} className="button button-secondary button-small" disabled={pending || complete}>
      {pending ? "담는 중…" : complete ? "장바구니에 담김" : "장바구니 담기"}
    </button>
    {message && <p className="muted small" role="status">{message}</p>}
  </div>;
}
