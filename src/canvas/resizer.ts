import { useCanvas } from "../store/canvasStore";

/** Krom yeniden boyutlandırma tutamaçları; boyutlandırma başında geri alma geçmişine yazar. */
export const resizerProps = {
  lineClassName: "chrome-resize-line",
  handleClassName: "chrome-resize-handle",
  onResizeStart: () => useCanvas.getState().commit(),
};
