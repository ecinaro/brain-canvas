import { useEffect, useState } from "react";
import { create } from "zustand";

/** Genel onay penceresi (silme gibi geri dönüşü önemli işler ve şablon değişkenleri için). */
type AskReq = {
  title: string;
  body?: string;
  ok: string;
  /** Doldurulacak alanlar (şablon değişkenleri) */
  fields?: string[];
  resolve: (v: Record<string, string> | null) => void;
};

const useAsk = create<{ req: AskReq | null }>(() => ({ req: null }));

export function ask(title: string, body?: string, ok = "Onayla"): Promise<boolean> {
  return new Promise((resolve) => {
    useAsk.getState().req?.resolve(null);
    useAsk.setState({ req: { title, body, ok, resolve: (v) => resolve(!!v) } });
  });
}

export function askFields(title: string, fields: string[], body?: string): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    useAsk.getState().req?.resolve(null);
    useAsk.setState({ req: { title, body, ok: "Yerleştir", fields, resolve } });
  });
}

export function AskCard() {
  const req = useAsk((s) => s.req);
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => setVals({}), [req]);
  if (!req) return null;
  const done = (ok: boolean) => {
    req.resolve(ok ? vals : null);
    useAsk.setState({ req: null });
  };
  return (
    <div
      className="confirm-wrap"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") done(false);
        if (e.key === "Enter" && !e.shiftKey) done(true);
      }}
    >
      <div className="confirm chrome-panel">
        <div className="title-font confirm-title">{req.title}</div>
        {req.body && <div className="serif-font confirm-sub">{req.body}</div>}
        {req.fields?.map((f, i) => (
          <label key={f} className="ask-field">
            <span>{f}</span>
            <input
              autoFocus={i === 0}
              className="ask-input"
              value={vals[f] ?? ""}
              onChange={(e) => setVals({ ...vals, [f]: e.target.value })}
            />
          </label>
        ))}
        <div className="confirm-actions">
          <button className="chrome-btn" onClick={() => done(false)}>
            Vazgeç
          </button>
          <button autoFocus={!req.fields?.length} className="chrome-btn is-primary" onClick={() => done(true)}>
            {req.ok}
          </button>
        </div>
      </div>
    </div>
  );
}
