import { useEffect, useState } from "react";

type Item = { id: number; text: string };
let push: ((text: string) => void) | null = null;

/** Kısa bilgi/hata mesajı. Ekranın altında birkaç saniye görünür. */
export function toast(text: string) {
  push?.(text);
}

export function Toasts() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    push = (text) => {
      const id = Date.now() + Math.random();
      setItems((xs) => [...xs.slice(-2), { id, text }]);
      window.setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 4200);
    };
    return () => {
      push = null;
    };
  }, []);
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className="toast chrome-panel">
          {t.text}
        </div>
      ))}
    </div>
  );
}
