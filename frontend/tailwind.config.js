/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./showcase.html", "./src/**/*.{js,ts,jsx,tsx}", "!./src/__tests__/**"],
  theme: {
    extend: {
      colors: {
        canvas: "#171411",
        "canvas-deep": "#15120f",
        surface: "#1d1915",
        "surface-elevated": "#241f1a",
        hairline: "#2f2a24",
        ink: "#f2ece1",
        muted: "#a39686",
        dim: "#796d5e",
        accent: "#d6a054",
        gain: "#85c299",
        loss: "#d98276",
      },
      fontFamily: {
        serif: [
          '"Newsreader"',
          '"Noto Serif JP"',
          '"Noto Serif SC"',
          '"Hiragino Mincho ProN"',
          '"Songti SC"',
          '"Yu Mincho"',
          '"Iowan Old Style"',
          '"Palatino Linotype"',
          "Georgia",
          "serif",
        ],
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
    },
  },
  plugins: [],
};
