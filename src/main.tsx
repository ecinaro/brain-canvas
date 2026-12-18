// Temel tema önce yüklenir; bileşen stilleri onu ezebilsin.
import "./theme/fonts.css";
import "./theme/chrome.css";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { flushSave } from "./store/session";

// Masaüstü uygulamada tarayıcının sağ tık menüsü gösterilmez (yazı alanları hariç).
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!(t.tagName === "INPUT" || t.tagName === "TEXTAREA")) e.preventDefault();
});

/** Arayüz çökerse siyah ekran yerine hatayı ve yeniden yükleme düğmesini gösterir. Tuval zaten kayıtlı. */
class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch() {
    void flushSave().catch(() => {});
  }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <div className="overlay">
        <div className="first-run chrome-panel" style={{ maxWidth: 640 }}>
          <div className="title-font first-title">BİR ŞEY BOZULDU</div>
          <p className="first-note">Tuvalin kayıtlı. Bu metni kopyalayıp gönderirsen düzeltirim:</p>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, maxHeight: 260, overflow: "auto", userSelect: "text" }}>
            {`${e.message}\n${(e.stack ?? "").split("\n").slice(1, 6).join("\n")}`}
          </pre>
          <button className="chrome-btn is-primary" onClick={() => location.reload()}>
            Yeniden yükle
          </button>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Crash>
      <App />
    </Crash>
  </StrictMode>,
);
