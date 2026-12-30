import { ReactFlowProvider } from "@xyflow/react";
import { useEffect } from "react";
import { startAgent } from "./agent/agentStore";
import { ChatPanel } from "./agent/ChatPanel";
import { loadModels } from "./agent/models";
import { startTools } from "./agent/tools";
import { Canvas } from "./canvas/Canvas";
import { AssetsPage } from "./library/AssetsPage";
import { loadLibrary } from "./library/library";
import { loadCatalog } from "./providers/registry";
import { AskCard } from "./ui/Ask";
import { listen } from "@tauri-apps/api/event";
import { startI18n } from "./i18n/i18n";
import { isDesktop } from "./lib/backend";
import { startLinks } from "./store/share";
import { checkUpdate, firstSetup } from "./ui/SettingsExtra";
import { SetupWizard } from "./ui/SetupWizard";
import { useCanvas } from "./store/canvasStore";
import { boot, useSession } from "./store/session";
import { ChromeDefs, ChromeStar } from "./ui/ChromeDefs";
import { FirstRun } from "./ui/FirstRun";
import { LeftBar, ProjectTitle, TopRight } from "./ui/Shell";
import { ConfirmCard } from "./ui/Queue";
import { Toasts, toast } from "./ui/Toast";
import { Toolbar } from "./ui/Toolbar";
import { TextMenu } from "./ui/TextMenu";
import { TopupCard } from "./ui/Topup";

export default function App() {
  const theme = useCanvas((s) => s.theme);
  const status = useSession((s) => s.status);
  const error = useSession((s) => s.error);
  const lock = useSession((s) => s.setup?.lock_warning);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    void boot();
  }, []);

  useEffect(() => {
    if (status !== "ready") return;
    void startTools();
    void startAgent();
    void loadLibrary();
    void loadModels();
    void loadCatalog();
    void startLinks();
    void checkUpdate();
    firstSetup(useSession.getState().setup?.setup_done ?? true);
    if (isDesktop)
      void listen<{ ok: boolean; files?: number; error?: string }>("backup", (e) =>
        toast(e.payload.ok ? `Haftalık yedek alındı (${e.payload.files} dosya).` : `Haftalık yedek alınamadı: ${e.payload.error}`),
      );
  }, [status]);

  useEffect(() => startI18n(), []);

  useEffect(() => {
    if (lock) toast(`Bu veri klasörü "${lock}" bilgisayarında da açık görünüyor. Aynı anda iki yerde düzenleme yapma.`);
  }, [lock]);

  return (
    <ReactFlowProvider>
      <ChromeDefs />
      {status === "ready" && (
        <>
          <Canvas />
          <LeftBar />
          <ProjectTitle />
          <TopRight />
          <Toolbar />
          <ChatPanel />
          <AssetsPage />
          <ConfirmCard />
          <TopupCard />
          <AskCard />
          <SetupWizard />
        </>
      )}
      {status === "setup" && <FirstRun />}
      {status === "loading" && (
        <div className="overlay">
          <ChromeStar size={36} className="spin" />
        </div>
      )}
      {status === "error" && (
        <div className="overlay">
          <div className="first-run chrome-panel">
            <div className="title-font first-title">AÇILAMADI</div>
            <p className="first-note">{error}</p>
          </div>
        </div>
      )}
      <TextMenu />
      <Toasts />
    </ReactFlowProvider>
  );
}
