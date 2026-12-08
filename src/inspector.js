import {
  decodeHtmlEntities,
  extractAnchors,
  extractPlainTextUrls,
  resolveHttpUrl,
  stripTags,
  unwrapRedirectUrl,
} from "./html.js";
import { isThreadPaginationAnchor, normalizePageUrl } from "./pagination.js";
import { formatFetchError, formatHttpError } from "./errors.js";

const VIDEO_EXT_RE = /\.(mp4|webm|mkv|mov|avi|flv|m4v|m3u8|mpd)(?:$|[?#])/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:$|[?#])/i;
const AUDIO_EXT_RE = /\.(mp3|flac|wav|ogg|m4a|aac|opus)(?:$|[?#])/i;
const ARCHIVE_OR_DOC_EXT_RE = /\.(zip|rar|7z|tar|gz|pdf|iso|exe|apk)(?:$|[?#])/i;

const IGNORE_GALLERY_LINK_RE =
  /\/(login|register|signup|logout|account|profile|settings|privacy|terms|dmca|contact|about|help|faq|search|tags?|categories?)\b/i;

const GALLERY_ITEM_PATH_RE =
  /\/(view|file|files|image|images|img|photo|photos|pic|pics|video|videos|watch|clip|media|item|v|i|p|f)\b|[?&](id|view|file|photo|image|video|v)=/i;

function parseTagAttributes(attrString) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val.trim());
  }
  return attrs;
}

function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = num;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function extractTitle(html) {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripTags(match[1]) : "";
}

function extractFirstHeading(html) {
  const match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  return match ? stripTags(match[1]) : "";
}

function extractMetaTags(html) {
  const meta = {};
  const re = /<meta\b([^>]*)>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const key = (attrs.property || attrs.name || attrs.itemprop || "").toLowerCase();
    const content = attrs.content || "";
    if (!key || !content) continue;
    if (meta[key] === undefined) {
      meta[key] = content;
    } else if (Array.isArray(meta[key])) {
      meta[key].push(content);
    } else {
      meta[key] = [meta[key], content];
    }
  }
  return meta;
}

function firstMeta(meta, keys) {
  for (const k of keys) {
    const v = meta[k];
    if (Array.isArray(v)) {
      if (v[0]) return v[0];
    } else if (v) {
      return v;
    }
  }
  return "";
}

function allMeta(meta, keys) {
  const out = [];
  for (const k of keys) {
    const v = meta[k];
    if (Array.isArray(v)) out.push(...v);
    else if (v) out.push(v);
  }
  return out;
}

function extractJsonLdObjects(html) {
  const objects = [];
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length > 0) {
        const obj = queue.shift();
        if (!obj || typeof obj !== "object") continue;
        if (Array.isArray(obj["@graph"])) {
          queue.push(...obj["@graph"]);
        }
        objects.push(obj);
      }
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }
  return objects;
}

function findMediaJsonLd(jsonLdObjects) {
  for (const obj of jsonLdObjects) {
    const typeVal = String(obj["@type"] || "").toLowerCase();
    if (
      typeVal.includes("video") ||
      typeVal.includes("image") ||
      typeVal.includes("media") ||
      obj.contentUrl ||
      obj.embedUrl
    ) {
      return obj;
    }
  }
  return null;
}

function extractVideoAndSourceElements(html, baseUrl) {
  const videoUrls = [];
  const posterUrls = [];
  const mimeTypes = [];

  const videoTagRe = /<video\b([^>]*)>([\s\S]*?)<\/video>/gi;
  let vMatch;
  while ((vMatch = videoTagRe.exec(html)) !== null) {
    const vAttrs = parseTagAttributes(vMatch[1]);
    const src = resolveHttpUrl(vAttrs.src || vAttrs["data-src"], baseUrl);
    if (src) videoUrls.push(src);
    const poster = resolveHttpUrl(vAttrs.poster || vAttrs["data-poster"], baseUrl);
    if (poster) posterUrls.push(poster);
    if (vAttrs.type) mimeTypes.push(vAttrs.type);

    const srcRe = /<source\b([^>]*)>/gi;
    let sMatch;
    while ((sMatch = srcRe.exec(vMatch[2])) !== null) {
      const sAttrs = parseTagAttributes(sMatch[1]);
      const sourceUrl = resolveHttpUrl(sAttrs.src || sAttrs["data-src"], baseUrl);
      if (sourceUrl) videoUrls.push(sourceUrl);
      if (sAttrs.type) mimeTypes.push(sAttrs.type);
    }
  }

  // Standalone <source> elements outside <video>
  const standaloneSourceRe = /<source\b([^>]*)>/gi;
  let ssMatch;
  while ((ssMatch = standaloneSourceRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(ssMatch[1]);
    const sourceUrl = resolveHttpUrl(attrs.src || attrs["data-src"], baseUrl);
    if (sourceUrl && !videoUrls.includes(sourceUrl)) {
      videoUrls.push(sourceUrl);
    }
    if (attrs.type && !mimeTypes.includes(attrs.type)) {
      mimeTypes.push(attrs.type);
    }
  }

  return { videoUrls, posterUrls, mimeTypes };
}

function extractInlineScriptMediaUrls(html, baseUrl) {
  const found = [];
  const rawMatches = html.match(/https?:\/\/[^\s"'<>\\`]+/gi) || [];
  for (const raw of rawMatches) {
    const cleaned = decodeHtmlEntities(raw).replace(/[),.;:!?\]}>'"]+$/, "");
    if (VIDEO_EXT_RE.test(cleaned)) {
      const resolved = resolveHttpUrl(cleaned, baseUrl);
      if (resolved) found.push(resolved);
    }
  }
  // Also match relative paths ending in video stream extensions like "/streams/abc/master.m3u8"
  const relRe = /["'](\/[^"'\s<>]+\.(?:mp4|webm|m3u8|mpd|mov)(?:\?[^"'\s<>]*)?)["']/gi;
  let rMatch;
  while ((rMatch = relRe.exec(html)) !== null) {
    const resolved = resolveHttpUrl(rMatch[1], baseUrl);
    if (resolved) found.push(resolved);
  }
  return [...new Set(found)];
}

function extractImages(html, baseUrl) {
  const images = [];
  const imgRe = /<img\b([^>]*)>/gi;
  let match;
  while ((match = imgRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const src = resolveHttpUrl(
      attrs.src || attrs["data-src"] || attrs["data-original"] || attrs["data-lazy-src"],
      baseUrl
    );
    if (!src) continue;
    const width = Number(attrs.width) || null;
    const height = Number(attrs.height) || null;
    images.push({
      url: src,
      alt: attrs.alt || attrs.title || "",
      width,
      height,
      className: (attrs.class || "").toLowerCase(),
    });
  }
  return images;
}

function extractTagsFromHtml(html, meta, jsonLd) {
  const tags = new Set();
  for (const kw of allMeta(meta, ["keywords", "article:tag", "video:tag"])) {
    for (const part of kw.split(",")) {
      const clean = part.trim();
      if (clean && clean.length <= 48) tags.add(clean);
    }
  }
  if (jsonLd?.keywords) {
    const kwList = Array.isArray(jsonLd.keywords)
      ? jsonLd.keywords
      : String(jsonLd.keywords).split(",");
    for (const part of kwList) {
      const clean = String(part).trim();
      if (clean && clean.length <= 48) tags.add(clean);
    }
  }
  const tagAnchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = tagAnchorRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    const rel = (attrs.rel || "").toLowerCase();
    const cls = (attrs.class || "").toLowerCase();
    if (rel.includes("tag") || /\btag\b/.test(cls)) {
      const label = stripTags(m[2]);
      if (label && label.length <= 40) tags.add(label);
    }
  }
  return [...tags].slice(0, 25);
}

function extractContextHintsFromText(html) {
  const text = stripTags(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  );

  const durationMatch = text.match(
    /(?:duration|length|runtime|süre)\s*[:\-]\s*(\d{1,2}:\d{2}(?::\d{2})?|\d+\s*(?:min|sec|dk|sn))/i
  );
  const sizeMatch = text.match(
    /(?:file\s*size|size|boyut)\s*[:\-]\s*(\d+(?:[.,]\d+)?\s*(?:KB|MB|GB|TB|MiB|GiB))/i
  );
  const resMatch = text.match(
    /(?:resolution|quality|çözünürlük)\s*[:\-]\s*(\d{3,4}\s*x\s*\d{3,4}|4K|2160p|1440p|1080p|720p|480p)/i
  );

  return {
    duration: durationMatch ? durationMatch[1].trim() : null,
    fileSize: sizeMatch ? sizeMatch[1].trim() : null,
    dimensions: resMatch ? resMatch[1].replace(/\s+/g, "") : null,
  };
}

function classifyDirectMediaType(contentType, url) {
  const ct = (contentType || "").toLowerCase();
  if (ct.startsWith("video/") || ct.includes("mpegurl") || ct.includes("dash+xml") || VIDEO_EXT_RE.test(url)) {
    return "video";
  }
  if (ct.startsWith("image/") || IMAGE_EXT_RE.test(url)) {
    return "photo";
  }
  if (ct.startsWith("audio/") || AUDIO_EXT_RE.test(url)) {
    return "audio";
  }
  return "file";
}

function filenameFromUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    const seg = parsed.pathname.split("/").filter(Boolean).pop();
    return seg ? decodeURIComponent(seg) : urlString;
  } catch {
    return urlString;
  }
}

/**
 * Extract rich single-file / streaming media context from an HTML page.
 */
export function extractSingleMediaContext(html, pageUrl, extraContext = {}) {
  const meta = extractMetaTags(html);
  const jsonLdObjects = extractJsonLdObjects(html);
  const mediaJsonLd = findMediaJsonLd(jsonLdObjects);
  const { videoUrls, posterUrls, mimeTypes } = extractVideoAndSourceElements(html, pageUrl);
  const inlineStreamUrls = extractInlineScriptMediaUrls(html, pageUrl);
  const images = extractImages(html, pageUrl);
  const anchors = extractAnchors(html, pageUrl);
  const textHints = extractContextHintsFromText(html);

  const pageTitle =
    firstMeta(meta, ["og:title", "twitter:title"]) ||
    (mediaJsonLd?.name ? String(mediaJsonLd.name).trim() : "") ||
    extractTitle(html) ||
    extractFirstHeading(html) ||
    extraContext.cardTitle ||
    filenameFromUrl(pageUrl);

  const description =
    firstMeta(meta, ["og:description", "twitter:description", "description"]) ||
    (mediaJsonLd?.description ? String(mediaJsonLd.description).trim() : "") ||
    extraContext.caption ||
    "";

  const mediaUrls = new Set();
  for (const u of videoUrls) mediaUrls.add(u);
  for (const u of inlineStreamUrls) mediaUrls.add(u);

  for (const key of [
    "og:video",
    "og:video:url",
    "og:video:secure_url",
    "twitter:player:stream",
  ]) {
    const resolved = resolveHttpUrl(firstMeta(meta, [key]), pageUrl);
    if (resolved) mediaUrls.add(resolved);
  }

  if (mediaJsonLd?.contentUrl) {
    const resolved = resolveHttpUrl(String(mediaJsonLd.contentUrl), pageUrl);
    if (resolved) mediaUrls.add(resolved);
  }

  // Check download links or direct media anchors
  for (const anchor of anchors) {
    const u = unwrapRedirectUrl(anchor.url);
    const isDownloadLabel = /\b(download|indir|original|full\s*size|source)\b/i.test(
      `${anchor.text} ${anchor.className} ${anchor.title}`
    );
    if (VIDEO_EXT_RE.test(u) || (isDownloadLabel && (IMAGE_EXT_RE.test(u) || ARCHIVE_OR_DOC_EXT_RE.test(u)))) {
      mediaUrls.add(u);
    }
  }

  const ogImage = resolveHttpUrl(firstMeta(meta, ["og:image", "og:image:secure_url", "twitter:image"]), pageUrl);
  const ldThumb = mediaJsonLd?.thumbnailUrl
    ? resolveHttpUrl(
        Array.isArray(mediaJsonLd.thumbnailUrl) ? mediaJsonLd.thumbnailUrl[0] : String(mediaJsonLd.thumbnailUrl),
        pageUrl
      )
    : null;
  const posterUrl = posterUrls[0] || ogImage || ldThumb || extraContext.thumbnailUrl || null;

  // Determine mediaType
  const hasVideoSignal =
    videoUrls.length > 0 ||
    inlineStreamUrls.length > 0 ||
    Boolean(firstMeta(meta, ["og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream"])) ||
    String(mediaJsonLd?.["@type"] || "").toLowerCase().includes("video") ||
    firstMeta(meta, ["og:type"]).toLowerCase().includes("video");

  let mediaType = "file";
  if (hasVideoSignal) {
    mediaType = "video";
  } else {
    // Check for direct image or primary photo
    const photoLinks = anchors
      .map((a) => unwrapRedirectUrl(a.url))
      .filter((u) => IMAGE_EXT_RE.test(u));
    for (const p of photoLinks) mediaUrls.add(p);

    const bestImage =
      ogImage ||
      (mediaJsonLd?.contentUrl && IMAGE_EXT_RE.test(String(mediaJsonLd.contentUrl))
        ? resolveHttpUrl(String(mediaJsonLd.contentUrl), pageUrl)
        : null) ||
      images.find((img) => !/(avatar|logo|icon|emoji|spinner)/i.test(img.url + " " + img.className))?.url;

    if (bestImage) {
      mediaUrls.add(bestImage);
      mediaType = "photo";
    } else if (mediaUrls.size > 0) {
      mediaType = classifyDirectMediaType("", [...mediaUrls][0]);
    }
  }

  const w = firstMeta(meta, ["og:video:width", "og:image:width"]) || mediaJsonLd?.width;
  const h = firstMeta(meta, ["og:video:height", "og:image:height"]) || mediaJsonLd?.height;
  const dimensions = w && h ? `${w}x${h}` : textHints.dimensions;

  const duration =
    firstMeta(meta, ["video:duration", "duration"]) ||
    (mediaJsonLd?.duration ? String(mediaJsonLd.duration) : null) ||
    textHints.duration;

  const fileSize =
    (mediaJsonLd?.contentSize ? String(mediaJsonLd.contentSize) : null) ||
    textHints.fileSize;

  const mimeType =
    mimeTypes[0] ||
    firstMeta(meta, ["og:video:type", "og:image:type"]) ||
    (mediaJsonLd?.encodingFormat ? String(mediaJsonLd.encodingFormat) : null) ||
    null;

  const author =
    firstMeta(meta, ["author", "article:author", "video:actor"]) ||
    (typeof mediaJsonLd?.author === "string"
      ? mediaJsonLd.author
      : mediaJsonLd?.author?.name || null);

  const publishedAt =
    firstMeta(meta, ["article:published_time", "og:updated_time", "date"]) ||
    (mediaJsonLd?.uploadDate ? String(mediaJsonLd.uploadDate) : null) ||
    null;

  const tags = extractTagsFromHtml(html, meta, mediaJsonLd);

  // Collect relevant context metadata
  const metadata = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k.startsWith("og:") || k.startsWith("twitter:") || k.startsWith("video:") || k === "description" || k === "author") {
      metadata[k] = v;
    }
  }

  return {
    itemUrl: pageUrl,
    pageTitle,
    mediaType,
    description,
    mediaUrls: [...mediaUrls],
    posterUrl,
    mimeType,
    duration,
    dimensions,
    fileSize,
    author,
    publishedAt,
    tags,
    foundOnGalleryPage: extraContext.foundOnGalleryPage || null,
    metadata,
  };
}

/**
 * Extract thumbnail image & text inside an <a>...</a> raw HTML snippet for gallery detection.
 */
function extractGalleryCardAnchors(html, pageUrl) {
  const cards = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1]);
    const url = resolveHttpUrl(attrs.href, pageUrl);
    if (!url) continue;

    const innerHtml = match[2];
    const rel = (attrs.rel || "").toLowerCase();
    const className = (attrs.class || "").toLowerCase();
    const ariaLabel = (attrs["aria-label"] || "").toLowerCase();
    const title = attrs.title || "";
    const text = stripTags(innerHtml);

    const imgMatch = innerHtml.match(/<img\b([^>]*)>/i);
    let thumbUrl = null;
    let imgAlt = "";
    if (imgMatch) {
      const imgAttrs = parseTagAttributes(imgMatch[1]);
      thumbUrl = resolveHttpUrl(
        imgAttrs.src || imgAttrs["data-src"] || imgAttrs["data-original"],
        pageUrl
      );
      imgAlt = imgAttrs.alt || imgAttrs.title || "";
    }

    cards.push({
      url,
      rel,
      className,
      ariaLabel,
      title,
      text,
      hasThumb: Boolean(thumbUrl),
      thumbUrl,
      cardTitle: text || title || imgAlt || "",
    });
  }

  return cards;
}

/**
 * Detect whether a page is a gallery / multi-file listing and extract candidate item links.
 */
export function detectGalleryItems(html, pageUrl) {
  const singleCheck = extractSingleMediaContext(html, pageUrl);
  const pageOrigin = new URL(pageUrl).origin;
  const pageNorm = normalizePageUrl(pageUrl);
  const cards = extractGalleryCardAnchors(html, pageUrl);

  // If the page explicitly embeds a single primary video player/stream, treat it as a single video page
  // rather than misclassifying "related videos" sidebar thumbnails as a gallery.
  const hasExplicitSingleVideo =
    singleCheck.mediaType === "video" &&
    singleCheck.mediaUrls.some((u) => VIDEO_EXT_RE.test(u) || u.includes("stream"));

  const meta = extractMetaTags(html);
  const ogType = firstMeta(meta, ["og:type"]).toLowerCase();
  if (hasExplicitSingleVideo || ogType.startsWith("video")) {
    return { isGallery: false, items: [] };
  }

  const candidateMap = new Map();
  for (const card of cards) {
    let parsed;
    try {
      parsed = new URL(card.url);
    } catch {
      continue;
    }

    const norm = normalizePageUrl(card.url);
    if (norm === pageNorm) continue;
    if (IGNORE_GALLERY_LINK_RE.test(parsed.pathname)) continue;
    if (isThreadPaginationAnchor(
      {
        url: card.url,
        rel: card.rel,
        text: card.text,
        ariaLabel: card.ariaLabel,
        title: card.title.toLowerCase(),
        className: card.className,
      },
      pageUrl
    )) {
      continue;
    }

    const unwrapped = unwrapRedirectUrl(card.url);
    const isDirectMedia =
      VIDEO_EXT_RE.test(unwrapped) ||
      IMAGE_EXT_RE.test(unwrapped) ||
      AUDIO_EXT_RE.test(unwrapped);

    const sameOrigin = parsed.origin === pageOrigin;
    if (!sameOrigin && !isDirectMedia) continue;

    // Ignore site logo / nav / avatar thumbnails
    if (/(logo|brand|avatar|header|footer|nav|social|share|icon)/i.test(card.className)) {
      continue;
    }

    const looksLikeItemLink =
      isDirectMedia ||
      card.hasThumb ||
      GALLERY_ITEM_PATH_RE.test(parsed.pathname + parsed.search);

    if (!looksLikeItemLink) continue;

    if (!candidateMap.has(norm)) {
      candidateMap.set(norm, {
        url: unwrapped,
        rawUrl: norm,
        isDirectMedia,
        cardTitle: card.cardTitle,
        thumbnailUrl: card.thumbUrl,
      });
    }
  }

  const candidates = [...candidateMap.values()];
  // Require at least 2 distinct item candidates to classify a page as a gallery
  if (candidates.length >= 2) {
    return { isGallery: true, items: candidates };
  }

  return { isGallery: false, items: [] };
}

/**
 * Inspect a scraped target-domain URL:
 * - If direct media/file -> extract file metadata from headers + URL
 * - If gallery page -> scan all gallery pages, visit each individual file page, and extract context
 * - If single file/streaming video page -> extract page title & all media context info
 */
export async function inspectTargetUrl(targetUrl, options) {
  const {
    fetcher,
    timeoutMs,
    userAgent,
    cookie,
    signal,
    delayMs = 200,
    maxGalleryPages = 20,
    maxGalleryItems = 100,
    sleep,
    emit = () => {},
  } = options;

  let firstRes;
  try {
    firstRes = await fetcher(targetUrl, {
      timeoutMs,
      userAgent,
      cookie,
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError" && signal?.aborted) throw err;
    const formatted = formatFetchError(targetUrl, err, { timeoutMs });
    return {
      status: "error",
      kind: "error",
      code: formatted.code,
      error: formatted.message,
      hint: formatted.hint,
      pageTitle: "",
      description: "",
      galleryPagesScanned: 0,
      itemCount: 0,
      items: [],
    };
  }

  if (!firstRes.ok) {
    const formatted = formatHttpError(targetUrl, firstRes.status);
    return {
      status: "error",
      kind: "error",
      code: formatted.code,
      error: formatted.message,
      hint: formatted.hint,
      pageTitle: "",
      description: "",
      galleryPagesScanned: 0,
      itemCount: 0,
      items: [],
    };
  }

  const resolvedStartUrl = firstRes.finalUrl || targetUrl;

  // Non-HTML response: direct image, video, or downloadable file
  if (!firstRes.html) {
    const mediaType = classifyDirectMediaType(firstRes.contentType, resolvedStartUrl);
    const title = filenameFromUrl(resolvedStartUrl);
    return {
      status: "ok",
      kind: "direct_file",
      pageTitle: title,
      description: "",
      galleryPagesScanned: 0,
      itemCount: 1,
      items: [
        {
          itemUrl: resolvedStartUrl,
          pageTitle: title,
          mediaType,
          description: "",
          mediaUrls: [resolvedStartUrl],
          posterUrl: mediaType === "photo" ? resolvedStartUrl : null,
          mimeType: firstRes.contentType || null,
          duration: null,
          dimensions: null,
          fileSize: formatBytes(firstRes.contentLength),
          author: null,
          publishedAt: null,
          tags: [],
          foundOnGalleryPage: null,
          metadata: {},
        },
      ],
    };
  }

  const galleryCheck = detectGalleryItems(firstRes.html, resolvedStartUrl);
  if (!galleryCheck.isGallery) {
    const singleItem = extractSingleMediaContext(firstRes.html, resolvedStartUrl);
    return {
      status: "ok",
      kind: "single",
      pageTitle: singleItem.pageTitle,
      description: singleItem.description,
      galleryPagesScanned: 0,
      itemCount: 1,
      items: [singleItem],
    };
  }

  // Gallery mode: crawl all paginated pages of this gallery, then inspect each item page
  const galleryTitle =
    firstMeta(extractMetaTags(firstRes.html), ["og:title", "twitter:title"]) ||
    extractTitle(firstRes.html) ||
    extractFirstHeading(firstRes.html) ||
    filenameFromUrl(resolvedStartUrl);
  const galleryDescription =
    firstMeta(extractMetaTags(firstRes.html), ["og:description", "description"]) || "";

  const galleryQueue = [normalizePageUrl(resolvedStartUrl)];
  const galleryQueued = new Set(galleryQueue);
  const galleryVisited = new Set();
  const discoveredItems = new Map();
  let galleryPagesScanned = 0;

  const pageCache = new Map([[normalizePageUrl(resolvedStartUrl), firstRes]]);

  while (galleryQueue.length > 0 && galleryPagesScanned < maxGalleryPages) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const currentGalleryUrl = galleryQueue.shift();
    if (galleryVisited.has(currentGalleryUrl)) continue;
    galleryVisited.add(currentGalleryUrl);
    galleryPagesScanned += 1;

    let res = pageCache.get(currentGalleryUrl);
    if (!res) {
      if (delayMs > 0) await sleep(delayMs, signal);
      emit({
        type: "status",
        message: `Scanning gallery page ${galleryPagesScanned}: ${currentGalleryUrl}`,
      });
      try {
        res = await fetcher(currentGalleryUrl, {
          timeoutMs,
          userAgent,
          cookie,
          signal,
        });
      } catch (err) {
        if (err?.name === "AbortError" && signal?.aborted) throw err;
        const formatted = formatFetchError(currentGalleryUrl, err, { timeoutMs });
        emit({ type: "error", url: currentGalleryUrl, message: formatted.message, hint: formatted.hint, code: formatted.code });
        continue;
      }
    }

    if (!res?.ok || !res.html) continue;

    const baseGalleryUrl = res.finalUrl || currentGalleryUrl;
    const { items: pageItems } = detectGalleryItems(res.html, baseGalleryUrl);

    for (const candidate of pageItems) {
      if (discoveredItems.size >= maxGalleryItems) break;
      if (!discoveredItems.has(candidate.url)) {
        discoveredItems.set(candidate.url, {
          ...candidate,
          foundOnGalleryPage: baseGalleryUrl,
        });
      }
    }

    // Queue next paginated gallery pages
    const anchors = extractAnchors(res.html, baseGalleryUrl);
    for (const anchor of anchors) {
      if (isThreadPaginationAnchor(anchor, resolvedStartUrl)) {
        const nextNorm = normalizePageUrl(anchor.url);
        if (!galleryVisited.has(nextNorm) && !galleryQueued.has(nextNorm)) {
          galleryQueued.add(nextNorm);
          galleryQueue.push(nextNorm);
        }
      }
    }
  }

  // Visit each individual file page (or record direct media items directly)
  const extractedItems = [];
  let itemIndex = 0;
  for (const candidate of discoveredItems.values()) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    itemIndex += 1;

    if (candidate.isDirectMedia) {
      const mediaType = classifyDirectMediaType("", candidate.url);
      extractedItems.push({
        itemUrl: candidate.url,
        pageTitle: candidate.cardTitle || filenameFromUrl(candidate.url),
        mediaType,
        description: "",
        mediaUrls: [candidate.url],
        posterUrl: candidate.thumbnailUrl || (mediaType === "photo" ? candidate.url : null),
        mimeType: null,
        duration: null,
        dimensions: null,
        fileSize: null,
        author: null,
        publishedAt: null,
        tags: [],
        foundOnGalleryPage: candidate.foundOnGalleryPage,
        metadata: {},
      });
      continue;
    }

    if (delayMs > 0) await sleep(delayMs, signal);
    emit({
      type: "status",
      message: `Inspecting gallery item ${itemIndex}/${discoveredItems.size}: ${candidate.url}`,
    });

    let itemRes;
    try {
      itemRes = await fetcher(candidate.url, {
        timeoutMs,
        userAgent,
        cookie,
        signal,
      });
    } catch (err) {
      if (err?.name === "AbortError" && signal?.aborted) throw err;
      const formatted = formatFetchError(candidate.url, err, { timeoutMs });
      emit({ type: "error", url: candidate.url, message: formatted.message, hint: formatted.hint, code: formatted.code });
      continue;
    }

    if (!itemRes?.ok) {
      if (itemRes) {
        const formatted = formatHttpError(candidate.url, itemRes.status);
        emit({ type: "error", url: candidate.url, message: formatted.message, hint: formatted.hint, code: formatted.code });
      }
      continue;
    }

    const finalItemUrl = itemRes.finalUrl || candidate.url;
    if (!itemRes.html) {
      const mediaType = classifyDirectMediaType(itemRes.contentType, finalItemUrl);
      extractedItems.push({
        itemUrl: finalItemUrl,
        pageTitle: candidate.cardTitle || filenameFromUrl(finalItemUrl),
        mediaType,
        description: "",
        mediaUrls: [finalItemUrl],
        posterUrl: candidate.thumbnailUrl || (mediaType === "photo" ? finalItemUrl : null),
        mimeType: itemRes.contentType || null,
        duration: null,
        dimensions: null,
        fileSize: formatBytes(itemRes.contentLength),
        author: null,
        publishedAt: null,
        tags: [],
        foundOnGalleryPage: candidate.foundOnGalleryPage,
        metadata: {},
      });
      continue;
    }

    const context = extractSingleMediaContext(itemRes.html, finalItemUrl, {
      cardTitle: candidate.cardTitle,
      thumbnailUrl: candidate.thumbnailUrl,
      foundOnGalleryPage: candidate.foundOnGalleryPage,
    });
    extractedItems.push(context);
  }

  return {
    status: "ok",
    kind: "gallery",
    pageTitle: galleryTitle,
    description: galleryDescription,
    galleryPagesScanned,
    itemCount: extractedItems.length,
    items: extractedItems,
  };
}
