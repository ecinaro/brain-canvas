import { useEffect, useRef } from "react";
import { Tldraw, getSnapshot, loadSnapshot, type Editor } from "tldraw";
import "tldraw/tldraw.css";

type Props = {
  /** Saved tldraw document snapshot (JSON). */
  doc: unknown;
  licenseKey?: string;
  onSave: (doc: unknown) => void;
  /** Called with the editor so the card can refresh screen bounds on pan/zoom. */
  onEditor: (editor: Editor | null) => void;
};

/** Full tldraw editor. Loaded lazily so the main bundle stays small. */
export default function TldrawBoard({ doc, licenseKey, onSave, onEditor }: Props) {
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    cleanup.current?.();
    onEditor(null);
  }, [onEditor]);

  return (
    <Tldraw
      licenseKey={licenseKey || undefined}
      colorScheme="dark"
      onMount={(editor) => {
        if (doc) {
          try {
            loadSnapshot(editor.store, { document: doc as never });
          } catch (err) {
            console.warn("tldraw snapshot could not be loaded", err);
          }
        }
        let timer: number | undefined;
        let dirty = false;
        const flush = () => {
          window.clearTimeout(timer);
          if (!dirty) return;
          dirty = false;
          saveRef.current(getSnapshot(editor.store).document);
        };
        const stop = editor.store.listen(
          () => {
            dirty = true;
            window.clearTimeout(timer);
            timer = window.setTimeout(flush, 600);
          },
          { scope: "document", source: "user" },
        );
        cleanup.current = () => {
          stop();
          flush();
        };
        onEditor(editor);
      }}
    />
  );
}
