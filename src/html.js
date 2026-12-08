const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Decode common named and numeric HTML entities in a string.
 */
export function decodeHtmlEntities(input) {
  if (!input) return "";
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, code) => {
    if (code[0] === "#") {
      const isHex = code[1] === "x" || code[1] === "X";
      const num = parseInt(isHex ? code.slice(2) : code.slice(1), isHex ? 16 : 10);
      return Number.isFinite(num) && num > 0 ? String.fromCodePoint(num) : match;
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

/**
 * Strip HTML tags and collapse whitespace.
 */
export function stripTags(html) {
  if (!html) return "";
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse key="value", key='value', or key=value attributes from an opening HTML tag.
 */
function parseAttributes(attrString) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(rawVal.trim());
  }
  return attrs;
}

/**
 * Resolve a potentially relative URL against a base URL, returning null if invalid or non-HTTP(S).
 */
export function resolveHttpUrl(rawHref, baseUrl) {
  if (!rawHref) return null;
  const trimmed = decodeHtmlEntities(rawHref).trim();
  if (!trimmed || /^(javascript|mailto|tel|data|blob|#):/i.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("#")) return null;

  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Extract all <a ...> anchor tags and their resolved HTTP(S) URLs and metadata.
 */
export function extractAnchors(html, baseUrl) {
  if (!html) return [];
  const anchors = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = anchorRegex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1]);
    const url = resolveHttpUrl(attrs.href, baseUrl);
    if (!url) continue;

    anchors.push({
      url,
      rawHref: attrs.href || "",
      text: stripTags(match[2]),
      rel: (attrs.rel || "").toLowerCase(),
      className: (attrs.class || "").toLowerCase(),
      ariaLabel: (attrs["aria-label"] || "").toLowerCase(),
      title: (attrs.title || "").toLowerCase(),
    });
  }

  return anchors;
}

/**
 * Extract plain-text HTTP(S) URLs from non-script/non-style HTML content.
 */
export function extractPlainTextUrls(html) {
  if (!html) return [];
  const cleaned = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  const text = decodeHtmlEntities(cleaned);
  const urlRegex = /\bhttps?:\/\/[^\s<>"'`]+/gi;
  const found = [];
  let match;

  while ((match = urlRegex.exec(text)) !== null) {
    const stripped = match[0].replace(/[),.;:!?\]}>'"]+$/, "");
    try {
      const parsed = new URL(stripped);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        found.push(parsed.toString());
      }
    } catch {
      // Ignore malformed plain-text URLs.
    }
  }

  return found;
}

const REDIRECT_PARAM_KEYS = ["url", "u", "target", "to", "link", "dest", "redir", "redirect"];

/**
 * Unwrap common forum outbound-redirect links (e.g., /redirect?url=https%3A%2F%2F...).
 */
export function unwrapRedirectUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    for (const key of REDIRECT_PARAM_KEYS) {
      const val = parsed.searchParams.get(key);
      if (val && /^https?:\/\//i.test(val.trim())) {
        return new URL(val.trim()).toString();
      }
    }
  } catch {
    // Fall back to original URL.
  }
  return urlString;
}
