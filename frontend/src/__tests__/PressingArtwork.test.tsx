import { fireEvent, render, screen } from "@testing-library/react";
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
  expect(container.querySelector(`image[href="${front}"]`)).toBeInTheDocument();
  await user.selectOptions(screen.getByRole("combobox", { name: /Side artwork/ }), "1");
  await user.click(screen.getByRole("button", { name: "Discogs photo 2" }));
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
  expect(spec.shellImages).toEqual(["/s1.jpg"]);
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

it("keeps the Discogs photo grid inside a separate scroll wrapper with square image frames", async () => {
  const photos = Array.from({ length: 15 }, (_, i) => {
    const url = `https://i.discogs.com/photo-${i + 1}.jpg`;
    return { url, thumbnail: url };
  });
  vi.spyOn(api, "getReleaseImages").mockResolvedValue(photos);
  const user = userEvent.setup();
  render(
    <DiscogsArtworkPicker
      releaseId={99}
      disabled={false}
      selected={photos[5].url}
      onSelect={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: /Browse this pressing/ }));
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
  expect(screen.getByText(/Side Artwork Slots/i)).toBeInTheDocument();

  const sideBGroup = screen.getByRole("group", { name: "LP 1 Side B artwork mode" });
  const fullBtn = sideBGroup.querySelector('button:nth-of-type(2)') as HTMLButtonElement;
  expect(fullBtn).toHaveTextContent("Full Disc");
  await user.click(fullBtn);
  expect(fullBtn).toHaveAttribute("aria-pressed", "true");
  expect(onDraftChange).toHaveBeenCalled();
  expect(onDraftChange.mock.lastCall?.[0].discs[0].back_art_mode).toBe("full");
});
