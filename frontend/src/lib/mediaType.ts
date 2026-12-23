import type { SeriesMediaType } from "../types";

export function mediaTypeLabel(mediaType?: SeriesMediaType | null): string {
  switch (mediaType) {
    case "anime":
      return "Anime";
    case "game":
      return "Game";
    case "movie":
      return "Movie";
    case "tv":
      return "TV";
    default:
      return "Other";
  }
}
