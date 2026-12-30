import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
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
