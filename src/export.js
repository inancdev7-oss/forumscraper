function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format scrape results (including deep inspection file context) into json, csv, or txt.
 */
export function formatResults(summary, format = "json") {
  const results = summary?.results || [];
  const normFormat = String(format || "json").toLowerCase();

  if (normFormat === "txt") {
    const lines = new Set();
    for (const r of results) {
      const items = r.inspection?.items || [];
      if (items.length === 0) {
        lines.add(r.url);
        continue;
      }
      for (const item of items) {
        if (item.mediaUrls && item.mediaUrls.length > 0) {
          for (const mUrl of item.mediaUrls) {
            lines.add(mUrl);
          }
        } else {
          lines.add(item.itemUrl || r.url);
        }
      }
    }
    return [...lines].join("\n");
  }

  if (normFormat === "csv") {
    const header = [
      "shared_url",
      "shared_domain",
      "source_kind",
      "gallery_title",
      "item_url",
      "item_title",
      "media_type",
      "media_urls",
      "poster_url",
      "duration",
      "dimensions",
      "file_size",
      "author",
      "published_at",
      "tags",
      "description",
      "found_on_forum_pages",
      "found_on_gallery_page",
    ].join(",");

    const rows = [];
    for (const r of results) {
      const kind = r.inspection?.kind || (summary?.deepInspect === false ? "skipped" : "unknown");
      const galleryTitle = kind === "gallery" ? r.inspection?.pageTitle || "" : "";
      const items = r.inspection?.items || [];

      if (items.length === 0) {
        rows.push(
          [
            escapeCsvCell(r.url),
            escapeCsvCell(r.domain),
            escapeCsvCell(kind),
            escapeCsvCell(r.inspection?.pageTitle || ""),
            escapeCsvCell(r.url),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(""),
            escapeCsvCell(r.inspection?.error || r.inspection?.description || ""),
            escapeCsvCell((r.foundOnPages || []).join(" | ")),
            escapeCsvCell(""),
          ].join(",")
        );
        continue;
      }

      for (const item of items) {
        rows.push(
          [
            escapeCsvCell(r.url),
            escapeCsvCell(r.domain),
            escapeCsvCell(kind),
            escapeCsvCell(galleryTitle),
            escapeCsvCell(item.itemUrl || r.url),
            escapeCsvCell(item.pageTitle || ""),
            escapeCsvCell(item.mediaType || ""),
            escapeCsvCell((item.mediaUrls || []).join(" | ")),
            escapeCsvCell(item.posterUrl || ""),
            escapeCsvCell(item.duration || ""),
            escapeCsvCell(item.dimensions || ""),
            escapeCsvCell(item.fileSize || ""),
            escapeCsvCell(item.author || ""),
            escapeCsvCell(item.publishedAt || ""),
            escapeCsvCell((item.tags || []).join(" | ")),
            escapeCsvCell(item.description || ""),
            escapeCsvCell((r.foundOnPages || []).join(" | ")),
            escapeCsvCell(item.foundOnGalleryPage || ""),
          ].join(",")
        );
      }
    }

    return [header, ...rows].join("\n");
  }

  return JSON.stringify(summary, null, 2);
}
