const PAGINATION_QUERY_KEYS = ["page", "p", "pg", "paged", "start", "offset", "st"];

/**
 * Normalize a URL by removing hash fragments and trailing whitespace.
 */
export function normalizePageUrl(urlString) {
  const parsed = new URL(urlString);
  parsed.hash = "";
  return parsed.toString();
}

/**
 * Strip common pagination suffixes/params to derive a canonical thread base path.
 */
function getThreadBaseKey(urlObj) {
  let pathname = urlObj.pathname
    .replace(/\/page-\d+\/?$/i, "")
    .replace(/\/page\/\d+\/?$/i, "")
    .replace(/\/p\d+\/?$/i, "")
    .replace(/-page-\d+(\.[a-z]+)$/i, "$1")
    .replace(/\/+$/, "");

  const keptParams = new URLSearchParams();
  for (const [k, v] of urlObj.searchParams.entries()) {
    if (!PAGINATION_QUERY_KEYS.includes(k.toLowerCase())) {
      keptParams.append(k, v);
    }
  }
  keptParams.sort();
  const qs = keptParams.toString();
  return `${urlObj.origin}${pathname}${qs ? `?${qs}` : ""}`;
}

/**
 * Determine whether an anchor represents a pagination link belonging to the same thread/forum page.
 */
export function isThreadPaginationAnchor(anchor, seedUrl) {
  let candidate;
  let seed;
  try {
    candidate = new URL(anchor.url);
    seed = new URL(seedUrl);
  } catch {
    return false;
  }

  if (candidate.origin !== seed.origin) return false;

  const seedBase = getThreadBaseKey(seed);
  const candidateBase = getThreadBaseKey(candidate);
  if (candidateBase !== seedBase) return false;

  // Check explicit rel="next" or next-button semantics
  const relTokens = anchor.rel.split(/\s+/);
  if (relTokens.includes("next")) return true;

  // Check pagination query parameter change
  for (const key of PAGINATION_QUERY_KEYS) {
    if (candidate.searchParams.has(key) && candidate.searchParams.get(key) !== seed.searchParams.get(key)) {
      if (/^\d+$/.test(candidate.searchParams.get(key))) {
        return true;
      }
    }
  }

  // Check pagination path segment patterns (/page-2, /page/2, /p2, -page-2.html)
  if (
    /\/(?:page-\d+|page\/\d+|p\d+)\/?$/i.test(candidate.pathname) ||
    /-page-\d+\.[a-z]+$/i.test(candidate.pathname)
  ) {
    return true;
  }

  // Check numeric page buttons or Next/Sonraki labels within same base
  const label = `${anchor.text} ${anchor.ariaLabel} ${anchor.title}`.trim();
  if (
    candidate.toString() !== seed.toString() &&
    (/^\d{1,4}$/.test(label) || /\b(next|sonraki|ileri)\b/i.test(label) || anchor.className.includes("next"))
  ) {
    return true;
  }

  return false;
}

const THREAD_PATH_PATTERNS = [
  /\/threads?\//i,
  /\/topics?\//i,
  /\/t\/[^/]+/i,
  /\/discussions?\//i,
  /\/questions?\//i,
  /showthread\.php/i,
  /viewtopic\.php/i,
];

const IGNORE_DISCOVERY_PATTERNS = [
  /\/(login|register|signup|logout|members?|users?|profile|search|tags?|categories)\b/i,
  /\.(png|jpe?g|gif|webp|svg|css|js|ico|pdf|zip)$/i,
];

/**
 * Discover likely thread URLs from a forum index page's anchors.
 */
export function discoverThreadUrls(anchors, indexUrl) {
  let base;
  try {
    base = new URL(indexUrl);
  } catch {
    return [];
  }

  const indexNorm = normalizePageUrl(indexUrl);
  const discovered = new Set();

  for (const anchor of anchors) {
    let candidate;
    try {
      candidate = new URL(anchor.url);
    } catch {
      continue;
    }

    if (candidate.origin !== base.origin) continue;
    const norm = normalizePageUrl(candidate.toString());
    if (norm === indexNorm) continue;
    if (IGNORE_DISCOVERY_PATTERNS.some((re) => re.test(candidate.pathname))) continue;
    if (isThreadPaginationAnchor(anchor, indexUrl)) continue;

    const matchesKnownThreadPattern = THREAD_PATH_PATTERNS.some((re) => re.test(candidate.pathname + candidate.search));
    const isChildOfIndex =
      base.pathname !== "/" &&
      candidate.pathname.startsWith(base.pathname.replace(/\/+$/, "") + "/") &&
      candidate.pathname.length > base.pathname.length + 2;

    if (matchesKnownThreadPattern || isChildOfIndex) {
      discovered.add(norm);
    }
  }

  return [...discovered];
}
