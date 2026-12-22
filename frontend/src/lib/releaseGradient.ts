import type { CSSProperties } from "react";
import type { CoverPaletteInfo } from "../types";

export function buildReleaseGradientStyle(palette: CoverPaletteInfo | null): CSSProperties {
  if (palette) {
    return {
      backgroundImage: [
        "radial-gradient(ellipse 98% 96% at 50% 45%, transparent 42%, rgba(8, 7, 6, 0.48) 100%)",
        `radial-gradient(ellipse 68% 68% at 26% 48%, ${palette.primary}a6 0%, transparent 72%)`,
        `radial-gradient(ellipse 62% 58% at 86% 16%, ${palette.secondary}66 0%, transparent 66%)`,
        `linear-gradient(135deg, ${palette.primary} 0%, ${palette.secondary} 58%, #15120f 100%)`,
      ].join(", "),
    };
  }
  return {
    backgroundImage: [
      "radial-gradient(ellipse 98% 96% at 50% 45%, transparent 42%, rgba(8, 7, 6, 0.48) 100%)",
      "radial-gradient(ellipse 68% 68% at 26% 48%, rgba(214, 160, 84, 0.34) 0%, transparent 72%)",
      "radial-gradient(ellipse 62% 58% at 86% 16%, rgba(148, 107, 69, 0.20) 0%, transparent 66%)",
      "linear-gradient(135deg, #2b2117 0%, #15120f 100%)",
    ].join(", "),
  };
}
