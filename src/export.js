function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format scrape results into json, csv, or txt.
 */
export function formatResults(summary, format = "json") {
  const results = summary?.results || [];
  const normFormat = String(format || "json").toLowerCase();

  if (normFormat === "txt") {
    return results.map((r) => r.url).join("\n");
  }

  if (normFormat === "csv") {
    const header = ["url", "domain", "occurrences", "anchor_texts", "found_on_pages"].join(",");
    const rows = results.map((r) =>
      [
        escapeCsvCell(r.url),
        escapeCsvCell(r.domain),
        escapeCsvCell(r.count),
        escapeCsvCell((r.anchorTexts || []).join(" | ")),
        escapeCsvCell((r.foundOnPages || []).join(" | ")),
      ].join(",")
    );
    return [header, ...rows].join("\n");
  }

  return JSON.stringify(summary, null, 2);
}
