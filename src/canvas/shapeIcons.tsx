import { Circle, Minus, MoveUpRight, Square, Star } from "lucide-react";
import type { ReactNode } from "react";
import type { ShapeKind } from "../store/types";

export const SHAPE_ICONS: Record<ShapeKind, { label: string; icon: ReactNode }> = {
  rect: { label: "Dikdörtgen", icon: <Square size={15} /> },
  ellipse: { label: "Elips", icon: <Circle size={15} /> },
  line: { label: "Çizgi", icon: <Minus size={15} style={{ transform: "rotate(-45deg)" }} /> },
  arrow: { label: "Ok", icon: <MoveUpRight size={15} /> },
  star: { label: "Yıldız", icon: <Star size={15} /> },
};
