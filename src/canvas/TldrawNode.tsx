import { NodeResizer, useViewport, type NodeProps } from "@xyflow/react";
import { KeyRound, PenTool } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "tldraw";
import { useCanvas } from "../store/canvasStore";
import type { TldrawNode } from "../store/types";
import { toast } from "../ui/Toast";
import { resizerProps } from "./resizer";

const TldrawBoard = lazy(() => import("./TldrawBoard"));

const LICENSE_KEY = "bc-tldraw-license";
const HOBBY_URL = "https://tldraw.dev/get-a-license/hobby";
const HEADER = 30;

/** The webview cannot open outside links, so copy it for the browser. */
const copyHobbyLink = (e: React.MouseEvent) => {
  e.preventDefault();
  void navigator.clipboard.writeText(HOBBY_URL).then(
    () => toast("Link kopyalandı. Tarayıcına yapıştır: tldraw.dev/get-a-license/hobby"),
    () => toast("tldraw.dev/get-a-license/hobby"),
  );
};

/** Adds an empty tldraw card with its center at the given flow point. */
export function addTldrawCard(center: { x: number; y: number }) {
  const w = 640;
  const h = 440;
  useCanvas.getState().addNode({
    id: crypto.randomUUID(),
    type: "tldraw",
    position: { x: center.x - w / 2, y: center.y - h / 2 },
    width: w,
    height: h,
    data: { title: "tldraw" },
  });
}

export const readTldrawLicense = () => localStorage.getItem(LICENSE_KEY) ?? "";

/**
 * A card that holds a full tldraw board. The board is counter-scaled against the
 * canvas zoom, so tldraw always gets real screen pixels and pointer math stays right.
 */
export function TldrawNodeView(props: NodeProps<TldrawNode>) {
  const { id, data, selected, width = 640, height = 440, positionAbsoluteX, positionAbsoluteY } = props;
  const { zoom, x, y } = useViewport();
  const editorRef = useRef<Editor | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [license, setLicense] = useState(readTldrawLicense);
  const [askKey, setAskKey] = useState(false);

  const onEditor = useCallback((e: Editor | null) => {
    editorRef.current = e;
  }, []);
  const onSave = useCallback((doc: unknown) => useCanvas.getState().updateData(id, { doc }, { commit: false }), [id]);

  // The card moves on screen when the canvas pans or zooms; tell tldraw where it is now.
  useEffect(() => {
    const e = editorRef.current;
    const el = boxRef.current;
    if (!e || !el) return;
    const raf = requestAnimationFrame(() => e.updateViewportScreenBounds(el));
    return () => cancelAnimationFrame(raf);
  }, [zoom, x, y, positionAbsoluteX, positionAbsoluteY, width, height]);

  const bodyH = Math.max(80, height - HEADER);
  const isDev = import.meta.env.DEV;

  return (
    <>
      <NodeResizer {...resizerProps} isVisible={selected} minWidth={320} minHeight={240} />
      <div className={`tldraw-card ${selected ? "is-selected" : ""}`} style={{ width, height }}>
        <div className="tldraw-card-head">
          <PenTool size={14} className="no-chrome" />
          <span className="tldraw-card-title">{data.title || "tldraw"}</span>
          <button
            className="tldraw-card-btn nodrag"
            title="tldraw lisans anahtarı"
            onClick={() => setAskKey((v) => !v)}
          >
            <KeyRound size={13} className="no-chrome" />
          </button>
        </div>
        {askKey && (
          <div className="tldraw-card-key nodrag nokey">
            <input
              type="password"
              placeholder="tldraw lisans anahtarını yapıştır"
              defaultValue={license}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v) localStorage.setItem(LICENSE_KEY, v);
                else localStorage.removeItem(LICENSE_KEY);
                setLicense(v);
                setAskKey(false);
              }}
            />
            <a href={HOBBY_URL} onClick={copyHobbyLink}>
              Ücretsiz hobi lisansı al
            </a>
          </div>
        )}
        <div className="tldraw-card-body nodrag nowheel nopan nokey" style={{ height: bodyH }}>
          {!license && !isDev ? (
            <div className="tldraw-card-empty">
              <p>tldraw bir lisans anahtarı istiyor. Ticari olmayan kullanım için ücretsiz.</p>
              <a href={HOBBY_URL} onClick={copyHobbyLink}>
                Hobi lisansı al
              </a>
              <button className="tldraw-card-cta" onClick={() => setAskKey(true)}>
                Anahtarı yapıştır
              </button>
            </div>
          ) : (
            <div
              ref={boxRef}
              className="tldraw-card-scale"
              style={{ width: width * zoom, height: bodyH * zoom, transform: `scale(${1 / zoom})` }}
            >
              <Suspense fallback={<div className="tldraw-card-empty">tldraw yükleniyor…</div>}>
                <TldrawBoard key={license} doc={data.doc} licenseKey={license} onSave={onSave} onEditor={onEditor} />
              </Suspense>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
