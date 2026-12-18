import { RotateCw } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { useCanvas } from "../store/canvasStore";
import type { Transform } from "../store/types";

/**
 * Nesnenin içeriğini döndürür/çevirir ve seçiliyken üstte bir döndürme tutamacı gösterir.
 * Tutamacı sürükle: serbest 360°. Shift basılıyken 15° adımlarla.
 */
export function Transformable({
  id,
  data,
  selected,
  children,
}: {
  id: string;
  data: Transform;
  selected?: boolean;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const r = data.rotation ?? 0;
  const sx = data.flipH ? -1 : 1;
  const sy = data.flipV ? -1 : 1;

  const onPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = boxRef.current;
    if (!el) return;
    const st = useCanvas.getState();
    st.commit();
    const b = el.getBoundingClientRect();
    const cx = b.left + b.width / 2;
    const cy = b.top + b.height / 2;
    const startPointer = Math.atan2(e.clientY - cy, e.clientX - cx);
    const startRot = r;

    const move = (ev: PointerEvent) => {
      const a = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let deg = startRot + ((a - startPointer) * 180) / Math.PI;
      deg = ((deg % 360) + 360) % 360;
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      useCanvas.getState().updateData(id, { rotation: Math.round(deg * 10) / 10 }, { commit: false });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("is-rotating");
    };
    document.body.classList.add("is-rotating");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div ref={boxRef} className="xform">
      <div className="xform-inner" style={{ transform: `rotate(${r}deg) scale(${sx}, ${sy})` }}>
        {children}
      </div>
      {selected && (
        <div className="rotate-handle nodrag" onPointerDown={onPointerDown} title="Döndür (Shift: 15° adım)">
          <RotateCw size={11} />
          {r !== 0 && <span className="rotate-badge">{Math.round(r)}°</span>}
        </div>
      )}
    </div>
  );
}
