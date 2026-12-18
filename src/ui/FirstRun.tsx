import { FolderOpen } from "lucide-react";
import { useState } from "react";
import { pickFolder } from "../lib/backend";
import { chooseDataDir, useSession } from "../store/session";
import { ChromeStar } from "./ChromeDefs";

/** İlk açılış: veri klasörü seçimi. Uygulama bulut klasörü bulursa onu önerir. */
export function FirstRun() {
  const setup = useSession((s) => s.setup);
  const suggestions = setup?.suggestions ?? [];
  const [choice, setChoice] = useState(suggestions[0]?.path ?? "");
  const [busy, setBusy] = useState(false);

  return (
    <div className="overlay">
      <div className="first-run chrome-panel">
        <ChromeStar size={40} />
        <div className="title-font chrome-text first-title">BRAIN CANVAS</div>
        <div className="serif-font first-sub">Projelerin ve ürettiklerin nerede dursun?</div>
        <p className="first-note">
          Bütün projeler, görseller ve künyeler tek bir klasörde tutulur. Bulut klasörü seçersen yedeklenir; klasörü
          sonra taşırsan ya da paylaşırsan uygulama onu aynen açar.
        </p>
        <div className="choice-list">
          {suggestions.map((s) => (
            <button key={s.path} className={`choice ${choice === s.path ? "is-on" : ""}`} onClick={() => setChoice(s.path)}>
              <span className="choice-dot" />
              <span className="choice-text">
                <b>{s.label}</b>
                <code>{s.path}</code>
              </span>
            </button>
          ))}
          <button
            className="choice"
            onClick={async () => {
              const p = await pickFolder();
              if (p) setChoice(p);
            }}
          >
            <FolderOpen size={16} />
            <span className="choice-text">
              <b>Başka klasör seç…</b>
              {choice && !suggestions.some((s) => s.path === choice) && <code>{choice}</code>}
            </span>
          </button>
        </div>
        <button
          className="chrome-btn is-primary first-go"
          disabled={!choice || busy}
          onClick={async () => {
            setBusy(true);
            await chooseDataDir(choice);
            setBusy(false);
          }}
        >
          {busy ? "Hazırlanıyor…" : "Başla"}
        </button>
      </div>
    </div>
  );
}
