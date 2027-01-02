// @ts-expect-error Vitest runs in Node without @types/node in frontend tsconfig
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DiscogsArtworkPicker } from "../components/DiscogsArtworkPicker";
import { PressingOverrideEditor } from "../components/PressingOverrideEditor";
import { VinylDiscSvg } from "../components/VinylDiscSvg";
import { api } from "../lib/api";

const front = "https://i.discogs.com/a.jpg";
const back = "https://i.discogs.com/b.jpg";

afterEach(() => {
  vi.restoreAllMocks();
});

it("previews the selected face and saves distinct label photos for the same LP", async () => {
  const photos = vi.spyOn(api, "getReleaseImages").mockResolvedValue(
    [front, back].map((url) => ({ url, thumbnail: url })),
  );
  const save = vi.spyOn(api, "upsertPressingOverride").mockResolvedValue({
    release_id: 42, override: null,
  });
  const user = userEvent.setup();
  const { container } = render(
    <PressingOverrideEditor
      releaseId={42}
      formats={[{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]}
      savedOverride={null}
      draftOverride={null}
      onDraftChange={vi.fn()}
      onSaved={vi.fn()}
      onReset={vi.fn()}
      onError={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
  await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
  expect(container.querySelector(`image[href="${front}"]`)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Apply Photo" }));
  expect(container.querySelector(`image[href="${front}"]`)).toBeInTheDocument();
  await user.selectOptions(screen.getByRole("combobox", { name: /Side artwork/ }), "1");
  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
  await user.click(await screen.findByRole("button", { name: "Discogs photo 2" }));
  await user.click(screen.getByRole("button", { name: "Apply Photo" }));
  expect(container.querySelector(`image[href="${front}"]`)).not.toBeInTheDocument();
  expect(container.querySelector(`image[href="${back}"]`)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Save Pressing Override/ }));
  expect(save.mock.calls[0][1].discs[0]).toMatchObject({ front_image: front, back_image: back });
  expect(photos).toHaveBeenCalledTimes(1);
});

it("does not keep the previous release's Discogs photos after switching releases", async () => {
  vi.spyOn(api, "getReleaseImages").mockResolvedValue([{ url: front, thumbnail: front }]);
  const user = userEvent.setup();
  const editor = (releaseId: number) => (
    <PressingOverrideEditor
      releaseId={releaseId}
      formats={[{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]}
      savedOverride={null}
      draftOverride={null}
      onDraftChange={vi.fn()}
      onSaved={vi.fn()}
      onReset={vi.fn()}
      onError={vi.fn()}
    />
  );
  const { rerender } = render(editor(42));
  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
  expect(await screen.findByRole("button", { name: "Discogs photo 1" })).toBeInTheDocument();

  rerender(editor(43));
  expect(screen.queryByRole("button", { name: "Discogs photo 1" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Browse this pressing/ })).toBeInTheDocument();
});

it("flips full-face picture art and falls back to the sleeve on image failure", () => {
  const disc = {
    finish: "picture" as const, label: "Picture Disc", base: "#111111",
    secondary: "#222222", labelColor: "#aaaaaa", frontImage: front, backImage: back,
  };
  const props = { disc, uid: "test-disc", coverSrc: "sleeve.jpg" };
  const { container, rerender } = render(<VinylDiscSvg {...props} />);
  expect(container.querySelector(`image[href="${front}"]`)).toHaveAttribute("width", "258");
  rerender(<VinylDiscSvg {...props} isBackFace />);
  fireEvent.error(container.querySelector(`image[href="${back}"]`)!);
  expect(container.querySelector('image[href="sleeve.jpg"]')).toBeInTheDocument();
});

it("keeps the drawn side label under a label photo until the photo covers it", () => {
  const disc = {
    finish: "solid" as const, label: "Black", base: "#111111",
    secondary: "#222222", labelColor: "#c8a46a", frontImage: front,
  };
  const { container } = render(<VinylDiscSvg disc={disc} uid="label-photo" sideLabel="Side A" />);
  const photo = container.querySelector(`image[href="${front}"]`)!;
  const side = screen.getByText("SIDE A");
  expect(side.compareDocumentPosition(photo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("draws a CD as a printed label face over a clear hub and a rainbow play side", () => {
  const disc = {
    finish: "metallic" as const, label: "Compact Disc", base: "#b9bfc7",
    secondary: "#eef1f4", labelColor: "#d9dde2", optical: true,
  };
  const onHitClick = vi.fn();
  const props = { disc, uid: "cd", coverSrc: "sleeve.jpg", sideLabel: "Side A", onHitClick };
  const { container, rerender } = render(<VinylDiscSvg {...props} />);
  const surface = container.querySelector(".vinyl-disc-surface")!;
  expect(surface).toHaveAttribute("data-optical-face", "label");
  expect(container.querySelector("svg")).toHaveAttribute("data-finish", "optical");
  expect(container.querySelector('image[href="sleeve.jpg"]')).toBeInTheDocument();
  expect(container.querySelector(".optical-disc-rainbow")).toBeNull();
  expect(surface).not.toHaveTextContent(/side/i);
  fireEvent.click(container.querySelector(".disc-hit")!);
  expect(onHitClick).toHaveBeenCalledTimes(1);

  fireEvent.error(container.querySelector('image[href="sleeve.jpg"]')!);
  expect(container.querySelector("image")).toBeNull();

  rerender(<VinylDiscSvg {...props} isBackFace />);
  expect(surface).toHaveAttribute("data-optical-face", "play");
  expect(container.querySelector("image")).toBeNull();
  expect(container.querySelector('[data-optical-data="true"]')).toBeInTheDocument();
  expect(container.querySelector(".optical-disc-rainbow")).toBeInTheDocument();
});

it("aligns sparse media_art slots with empty-string placeholders", async () => {
  const { resolveVinylPressing } = await import("../lib/vinylPressing");
  const formats = [
    { name: "Vinyl", qty: "1", text: "", descriptions: ["LP", "Picture Disc"] },
    { name: "Vinyl", qty: "1", text: "Black", descriptions: ["LP"] },
  ];
  const spec = resolveVinylPressing(formats, null, {
    labels: ["", "", "/l2.jpg", ""],
    discs: ["/p0.jpg", ""],
    shells: ["", "/s1.jpg"],
  });
  expect(spec.discs[0].frontImage).toBe("/p0.jpg");
  expect(spec.discs[0].backImage).toBeUndefined();
  expect(spec.discs[1].frontImage).toBe("/l2.jpg");
  expect(spec.discs[1].backImage).toBeUndefined();
  expect(spec.shellImages).toEqual(["", "/s1.jpg"]);
});

it("toggles single-sided LP, auto-selects full-disc back art, supports blank mode, and saves", async () => {
  vi.spyOn(api, "getReleaseImages").mockResolvedValue([{ url: back, thumbnail: back }]);
  const save = vi.spyOn(api, "upsertPressingOverride").mockResolvedValue({
    release_id: 42,
    override: null,
  });
  const user = userEvent.setup();
  const { container } = render(
    <PressingOverrideEditor
      releaseId={42}
      formats={[{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]}
      savedOverride={null}
      draftOverride={null}
      onDraftChange={vi.fn()}
      onSaved={vi.fn()}
      onReset={vi.fn()}
      onError={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "LP 1 single-sided" }));
  const select = screen.getByRole("combobox", { name: /Side artwork/ });
  expect(
    Array.from(select.querySelectorAll("option")).map((o) => o.textContent),
  ).toContain("LP 1 · Blank Side");

  await user.selectOptions(select, "1");
  expect(screen.getByRole("button", { name: "Blank" })).toHaveAttribute("aria-pressed", "true");

  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
  await user.click(await screen.findByRole("button", { name: "Discogs photo 1" }));
  await user.click(screen.getByRole("button", { name: "Apply Photo" }));
  expect(screen.getByRole("button", { name: "Full disc" })).toHaveAttribute("aria-pressed", "true");
  expect(container.querySelector(`image[href="${back}"]`)).toHaveAttribute("width", "258");
  expect(
    Array.from(select.querySelectorAll("option")).map((o) => o.textContent),
  ).toContain("LP 1 · Back Art (custom)");

  // Switch front face to Blank and verify it clears mode cleanly
  await user.selectOptions(select, "0");
  await user.click(screen.getByRole("button", { name: "Blank" }));
  expect(screen.getByRole("button", { name: "Blank" })).toHaveAttribute("aria-pressed", "true");

  await user.click(screen.getByRole("button", { name: /Save Pressing Override/ }));
  expect(save.mock.calls[0][1].discs[0]).toMatchObject({
    single_sided: true,
    front_art_mode: "blank",
    front_image: null,
    back_art_mode: "full",
    back_image: back,
  });
});

it("renders a grooveless blank back with SINGLE-SIDED / BLANK BACK and no SIDE B or 33⅓ RPM", () => {
  const disc = {
    finish: "solid" as const,
    label: "Clear",
    base: "#222428",
    secondary: "#3a3e46",
    labelColor: "#c8a46a",
    singleSided: true,
  };
  const { container } = render(
    <VinylDiscSvg disc={disc} uid="blank-back-test" sideLabel="Blank Side" isBackFace />,
  );
  const svg = container.querySelector("svg")!;
  expect(svg).toHaveAttribute("data-single-sided-back", "true");
  expect(svg).not.toHaveAttribute("data-full-disc-art");
  expect(container.textContent).toContain("SINGLE-SIDED");
  expect(container.textContent).toContain("BLANK BACK");
  expect(container.textContent).not.toContain("SIDE B");
  expect(container.textContent).not.toContain("33⅓ RPM");
  // No concentric groove rings (only decorative hairline at r=78, clip/rim/center rings)
  expect(container.querySelector('circle[r="122"]')).toBeNull();
  expect(container.querySelector('circle[r="78"]')).not.toBeNull();
});

it("renders full-disc back art on a single-sided LP and falls back to blank back (not sleeve) on error", () => {
  const disc = {
    finish: "solid" as const,
    label: "Smoke",
    base: "#2d6e45",
    secondary: "#0f1115",
    labelColor: "#c8a46a",
    singleSided: true,
    backArtMode: "full" as const,
    backImage: back,
  };
  const { container } = render(
    <VinylDiscSvg
      disc={disc}
      uid="full-back-test"
      coverSrc="sleeve.jpg"
      sideLabel="Back Art"
      isBackFace
    />,
  );
  const svg = container.querySelector("svg")!;
  expect(svg).toHaveAttribute("data-single-sided-back", "true");
  expect(svg).toHaveAttribute("data-full-disc-art", "true");
  const img = container.querySelector(`image[href="${back}"]`)!;
  expect(img).toHaveAttribute("width", "258");
  expect(container.querySelector('[data-face-badge="back"]')).toBeNull();
  expect(container.querySelector('circle[r="122"]')).toBeNull();

  fireEvent.error(img);
  expect(container.querySelector('image[href="sleeve.jpg"]')).toBeNull();
  expect(svg).not.toHaveAttribute("data-full-disc-art");
  expect(container.textContent).toContain("SINGLE-SIDED");
  expect(container.textContent).toContain("BLANK BACK");
});

it("lets an automatically opened photo gallery recover from a stalled request", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: { url: string; thumbnail: string }[]) => void;
    const photos = vi.spyOn(api, "getReleaseImages")
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce([{ url: back, thumbnail: back }]);
    const select = vi.fn();
    render(<DiscogsArtworkPicker releaseId={42} defaultOpen disabled={false} onSelect={select} />);

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByRole("alert")).toHaveTextContent(/timed out/i);
    expect(photos.mock.calls[0][1]?.aborted).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    });
    await act(async () => finish([{ url: front, thumbnail: front }]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByAltText("Discogs photo 1"));
    expect(select).toHaveBeenCalledWith(back);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a manual photo request without treating cancellation as an error", async () => {
  const photos = vi.spyOn(api, "getReleaseImages").mockReturnValue(new Promise(() => {}));
  const user = userEvent.setup();
  const { unmount } = render(
    <DiscogsArtworkPicker releaseId={42} disabled={false} onSelect={vi.fn()} />,
  );
  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
  await user.click(screen.getByTestId("discogs-artwork-trigger"));
  expect(photos.mock.calls[0][1]?.aborted).toBe(true);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByTestId("discogs-artwork-trigger"));
  unmount();
  expect(photos.mock.calls[1][1]?.aborted).toBe(true);
});

it("keeps the Discogs photo grid inside a separate scroll wrapper with square image frames", async () => {
  const photos = Array.from({ length: 15 }, (_, i) => {
    const url = `https://i.discogs.com/photo-${i + 1}.jpg`;
    return { url, thumbnail: url };
  });
  vi.spyOn(api, "getReleaseImages").mockResolvedValue(photos);
  const user = userEvent.setup();
  render(
    <DiscogsArtworkPicker
      presentation="inline"
      releaseId={99}
      disabled={false}
      selected={photos[5].url}
      onSelect={vi.fn()}
    />,
  );

  const trigger = screen.getByTestId("discogs-artwork-trigger");
  expect(trigger.className).not.toMatch(/\bunderline\b/);
  await user.click(trigger);
  const scroll = await screen.findByTestId("discogs-artwork-scroll");
  const grid = screen.getByTestId("discogs-artwork-grid");

  expect(scroll).toHaveClass("overflow-y-auto", "max-h-72");
  expect(scroll).not.toHaveClass("grid");
  expect(scroll.className).toMatch(/\bmax-h-\S+/);

  expect(scroll).toContainElement(grid);
  expect(grid).toHaveClass("grid");
  expect(grid).not.toHaveClass("overflow-y-auto");
  expect(grid.className).not.toMatch(/\bmax-h-\S+/);

  for (let i = 1; i <= 15; i += 1) {
    const img = screen.getByRole("img", { name: `Discogs photo ${i}` });
    const btn = img.closest("button");
    expect(btn).not.toBeNull();
    const frame = img.parentElement;
    expect(frame).not.toBeNull();
    expect(frame?.tagName).toBe("SPAN");
    expect(frame).toHaveClass("aspect-square", "w-full");
    expect(img).toHaveClass("absolute", "inset-0", "h-full", "w-full", "object-contain");
  }
});

it("hides redundant Side artwork dropdown when hideSidePhotoPicker is true and exposes inline mode toggles", async () => {
  const user = userEvent.setup();
  const onDraftChange = vi.fn();
  render(
    <PressingOverrideEditor
      releaseId={42}
      embedded
      hideSidePhotoPicker
      formats={[{ name: "Vinyl", qty: "1", text: "", descriptions: ["LP"] }]}
      savedOverride={null}
      draftOverride={null}
      onDraftChange={onDraftChange}
      onSaved={vi.fn()}
      onReset={vi.fn()}
      onError={vi.fn()}
    />,
  );

  expect(screen.queryByRole("combobox", { name: /Side artwork/i })).not.toBeInTheDocument();
  expect(screen.queryByText(/Side Art Slots/i)).not.toBeInTheDocument();
  expect(screen.getByText(/Labels & Photos/i)).toBeInTheDocument();

  const sideBGroup = screen.getByRole("group", { name: "LP 1 Side B artwork mode" });
  const fullBtn = sideBGroup.querySelector('button:nth-of-type(2)') as HTMLButtonElement;
  expect(fullBtn).toHaveTextContent("Full Disc");
  await user.click(fullBtn);
  expect(fullBtn).toHaveAttribute("aria-pressed", "true");
  expect(onDraftChange).toHaveBeenCalled();
  expect(onDraftChange.mock.lastCall?.[0].discs[0].back_art_mode).toBe("full");
});

it("composites disc rotors on HTML DIV layers with zero SVG rotors and unique IDs", () => {
  const cases = [
    {
      name: "standard vinyl",
      disc: {
        finish: "black" as const,
        label: "Black",
        base: "#111214",
        secondary: "#222428",
        labelColor: "#c89b54",
      },
      uid: "gpu-std",
      sideLabel: "Side A",
    },
    {
      name: "picture disc",
      disc: {
        finish: "picture" as const,
        label: "Picture Disc",
        base: "#2b2d30",
        secondary: "#50545a",
        labelColor: "#d6cfc2",
      },
      uid: "gpu-pic",
      coverSrc: "https://example.com/pic.jpg",
      sideLabel: "Side A",
    },
    {
      name: "label-photo disc",
      disc: {
        finish: "splatter" as const,
        label: "Splatter",
        base: "#f0eee9",
        secondary: "#b8293d",
        labelColor: "#c89b54",
        frontImage: "https://example.com/label-a.jpg",
      },
      uid: "gpu-lbl",
      sideLabel: "Side A",
    },
    {
      name: "live-liquid disc",
      disc: {
        finish: "liquid" as const,
        label: "Liquid Filled",
        base: "#c4c9cf",
        secondary: "#1f5f9e",
        tertiary: "#7ac7ff",
        labelColor: "#e6e0d4",
      },
      uid: "gpu-liq",
      liveLiquid: true,
      sideLabel: "Side A",
    },
    {
      name: "CD label face",
      disc: {
        finish: "metallic" as const,
        label: "Compact Disc",
        base: "#b9bfc7",
        secondary: "#eef1f4",
        labelColor: "#d9dde2",
        optical: true,
      },
      uid: "gpu-cd",
      coverSrc: "https://example.com/cd.jpg",
    },
  ];

  for (const tc of cases) {
    const { container, unmount } = render(
      <VinylDiscSvg
        disc={tc.disc}
        uid={tc.uid}
        liveLiquid={tc.liveLiquid}
        coverSrc={tc.coverSrc}
        sideLabel={tc.sideLabel}
      />,
    );
    const rotors = container.querySelectorAll(".disc-rotor");
    expect(rotors, tc.name).toHaveLength(1);
    expect(rotors[0].tagName, tc.name).toBe("DIV");
    expect(container.querySelectorAll("svg .disc-rotor"), tc.name).toHaveLength(0);
    expect(container.querySelectorAll("g.disc-rotor"), tc.name).toHaveLength(0);
    expect(container.querySelectorAll("svg .now-playing-mini-spin"), tc.name).toHaveLength(0);
    expect(container.querySelector("svg")?.getAttribute("data-finish"), tc.name).toBe(
      tc.disc.optical ? "optical" : tc.disc.finish,
    );
    const ids = Array.from(container.querySelectorAll("[id]")).map((el) => el.id);
    expect(new Set(ids).size, `${tc.name} duplicate ids`).toBe(ids.length);
    unmount();
  }

  const css = readFileSync("src/index.css", "utf8");
  const rotorRule = css.match(/\.disc-rotor\s*\{[^}]*\}/)?.[0] ?? "";
  expect(rotorRule).toContain("transform-origin: 50% 50%");
  expect(rotorRule).not.toContain("transform-box: view-box");
  expect(rotorRule).toContain("will-change: transform");
  const hintArrowRule = css.match(/\.vinyl-hint-arrow\s*\{[^}]*\}/)?.[0] ?? "";
  expect(hintArrowRule).toContain("will-change: transform");
  // Vinyl discs use alpha-aware drop-shadow (never floating ::before/::after box-shadow rings);
  // sleeve discs keep gently spinning while dragPortal pauses the hidden source disc.
  expect(css).toContain("filter: drop-shadow(8px 6px 14px rgba(0, 0, 0, 0.58))");
  expect(css).not.toContain(".vinyl-disc::before");
  expect(css).not.toContain(".vinyl-drag-portal::before");
  expect(css).not.toContain('.vinyl-disc[data-disc-layer="sleeve"][data-disc-spinning="idle"]');
  expect(css).toContain('.vinyl-disc[data-disc-paused="true"]');
  expect(css).toContain("animation-play-state: paused");
  // F-08: detail-ambient uses inset: 0 without permanent will-change VRAM lock
  const ambientRule = css.match(/\.detail-ambient\s*\{[^}]*\}/)?.[0] ?? "";
  expect(ambientRule).toContain("inset: 0");
  expect(ambientRule).not.toContain("will-change");
});

it("requests sized media-art variants for local center labels (?w=256) and full-face discs (?w=384 / mini ?w=256)", () => {
  const localArt = "/api/covers/42/media-art/side_a.jpg";
  const labelDisc = {
    finish: "solid" as const,
    label: "Black",
    base: "#111111",
    secondary: "#222222",
    labelColor: "#c8a46a",
    frontImage: localArt,
  };
  const { container, unmount } = render(<VinylDiscSvg disc={labelDisc} uid="sized-label" />);
  expect(container.querySelector(`image[href="${localArt}?w=256"]`)).toBeInTheDocument();
  unmount();

  const picDisc = {
    finish: "picture" as const,
    label: "Picture Disc",
    base: "#111111",
    secondary: "#222222",
    labelColor: "#c8a46a",
    frontImage: localArt,
  };
  const full = render(<VinylDiscSvg disc={picDisc} uid="sized-pic-full" />);
  expect(full.container.querySelector(`image[href="${localArt}?w=384"]`)).toBeInTheDocument();
  full.unmount();

  const mini = render(<VinylDiscSvg disc={picDisc} uid="sized-pic-mini" mini />);
  expect(mini.container.querySelector(`image[href="${localArt}?w=256"]`)).toBeInTheDocument();
  mini.unmount();

  const cdDisc = {
    finish: "metallic" as const,
    label: "Compact Disc",
    base: "#b9bfc7",
    secondary: "#eef1f4",
    labelColor: "#d9dde2",
    optical: true,
    frontImage: localArt,
  };
  const cdStage = render(<VinylDiscSvg disc={cdDisc} uid="sized-cd-stage" />);
  expect(cdStage.container.querySelector(`image[href="${localArt}?w=384"]`)).toBeInTheDocument();
  cdStage.unmount();
});

it("omits ?w=256 / ?w=384 media-art width params when fullRes is true for zoomed whole discs", () => {
  const localArt = "/api/covers/42/media-art/side_a.jpg?v=9";
  const labelDisc = {
    finish: "solid" as const,
    label: "Black",
    base: "#111111",
    secondary: "#222222",
    labelColor: "#c8a46a",
    frontImage: localArt,
  };
  const labelZoom = render(<VinylDiscSvg disc={labelDisc} uid="fullres-label" fullRes />);
  expect(labelZoom.container.querySelector(`image[href="${localArt}"]`)).toBeInTheDocument();
  expect(labelZoom.container.querySelector('image[href*="w=256"]')).toBeNull();
  labelZoom.unmount();

  const picDisc = {
    finish: "picture" as const,
    label: "Picture Disc",
    base: "#111111",
    secondary: "#222222",
    labelColor: "#c8a46a",
    frontImage: localArt,
  };
  const picZoom = render(<VinylDiscSvg disc={picDisc} uid="fullres-pic" fullRes />);
  expect(picZoom.container.querySelector(`image[href="${localArt}"]`)).toBeInTheDocument();
  expect(picZoom.container.querySelector('image[href*="w=384"]')).toBeNull();
  picZoom.unmount();

  const cdDisc = {
    finish: "metallic" as const,
    label: "Compact Disc",
    base: "#b9bfc7",
    secondary: "#eef1f4",
    labelColor: "#d9dde2",
    optical: true,
    frontImage: localArt,
  };
  const cdZoom = render(<VinylDiscSvg disc={cdDisc} uid="fullres-cd" fullRes />);
  expect(cdZoom.container.querySelector(`image[href="${localArt}"]`)).toBeInTheDocument();
  expect(cdZoom.container.querySelector('image[href*="w=384"]')).toBeNull();
  cdZoom.unmount();
});
