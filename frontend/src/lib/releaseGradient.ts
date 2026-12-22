import type { CSSProperties } from "react";
import type { CoverPaletteInfo } from "../types";

export function buildReleaseGradientStyle(palette: CoverPaletteInfo | null): CSSProperties {
  if (palette) {
    return {
      backgroundImage: `radial-gradient(ellipse 72% 540px at 18% 110px, ${palette.primary} 0%, transparent 72%), radial-gradient(ellipse 64% 500px at 84% 70px, ${palette.secondary} 0%, transparent 74%), linear-gradient(180deg, ${palette.primary}4d 0%, ${palette.secondary}26 360px, rgba(11, 13, 18, 0.92) 740px, #0b0d12 100%)`,
    };
  }
  return {
    backgroundImage:
      "radial-gradient(ellipse 70% 480px at 18% 100px, rgba(245, 158, 11, 0.14) 0%, transparent 70%), radial-gradient(ellipse 60% 420px at 84% 80px, rgba(51, 65, 85, 0.30) 0%, transparent 72%), linear-gradient(180deg, rgba(21, 27, 40, 0.65) 0%, #0b0d12 720px, #0b0d12 100%)",
  };
}
