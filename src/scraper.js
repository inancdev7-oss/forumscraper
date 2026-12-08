import { extractAnchors, extractPlainTextUrls, unwrapRedirectUrl } from "./html.js";
import { matchUrlDomain, parseDomainList } from "./domains.js";
import { discoverThreadUrls, isThreadPaginationAnchor, normalizePageUrl } from "./pagination.js";
import { inspectTargetUrl } from "./inspector.js";
import { formatFetchError, formatHttpError } from "./errors.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function sleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function defaultFetchPage(url, { timeoutMs, userAgent, cookie, signal }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("Request timeout")), timeoutMs);

  const onParentAbort = () => controller.abort(signal.reason || new DOMException("Aborted", "AbortError"));
  signal?.addEventListener("abort", onParentAbort, { once: true });

  const headers = {
    "User-Agent": userAgent || DEFAULT_USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (cookie) {
    headers.Cookie = cookie;
  }

  try {
    const response = await fetch(url, {
      headers,
      redirect: "follow",
      signal: controller.signal,
    });
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const contentLength = response.headers.get("content-length");
    const text = contentType.includes("text/html") || contentType.includes("xhtml") || !contentType
      ? await response.text()
      : "";
    return {
      ok: response.ok,
      status: response.status,
      finalUrl: response.url || url,
      contentType,
      contentLength,
      html: text,
    };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Parse raw newline/comma-separated seed URLs into valid normalized HTTP(S) URLs.
 */
export function parseSeedUrls(input) {
  if (!input) return [];
  const rawList = Array.isArray(input)
    ? input
    : String(input).split(/[\r\n,;]+/);

  const urls = new Set();
  for (const raw of rawList) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        urls.add(normalizePageUrl(parsed.toString()));
      }
    } catch {
      // Skip invalid URLs.
    }
  }
  return [...urls];
}

/**
 * Scrape multi-page forum/thread URLs for shared links matching target domains.
 */
export async function scrapeForums(options) {
  const seedUrls = parseSeedUrls(options.urls);
  const targetDomains = parseDomainList(options.domains);

  if (seedUrls.length === 0) {
    throw new Error("At least one valid http(s) forum or thread URL is required.");
  }
  if (targetDomains.length === 0) {
    throw new Error("At least one target domain name is required.");
  }

  const includeSubdomains = options.includeSubdomains !== false;
  const includePlainTextUrls = options.includePlainTextUrls !== false;
  const unwrapRedirects = options.unwrapRedirects !== false;
  const discoverThreads = Boolean(options.discoverThreads);
  const deepInspect = options.deepInspect !== false;
  const maxPagesPerSeed = Math.max(1, Math.min(500, Number(options.maxPagesPerSeed) || 50));
  const maxThreads = Math.max(1, Math.min(200, Number(options.maxThreads) || 30));
  const maxGalleryPages = Math.max(1, Math.min(200, Number(options.maxGalleryPages) || 20));
  const maxGalleryItems = Math.max(1, Math.min(1000, Number(options.maxGalleryItems) || 100));
  const delayMs = Math.max(0, Number(options.delayMs ?? 300));
  const timeoutMs = Math.max(2000, Number(options.timeoutMs ?? 15000));
  const fetcher = options.fetcher || defaultFetchPage;
  const signal = options.signal;
  const emit = typeof options.onEvent === "function" ? options.onEvent : () => {};

  const visitedPages = new Set();
  const resultsMap = new Map();
  const errors = [];
  let pagesScanned = 0;

  function recordMatch(rawUrl, anchorText, pageUrl) {
    const effectiveUrl = unwrapRedirects ? unwrapRedirectUrl(rawUrl) : rawUrl;
    const matchedDomain = matchUrlDomain(effectiveUrl, targetDomains, { includeSubdomains });
    if (!matchedDomain) return;

    let normalized;
    try {
      const parsed = new URL(effectiveUrl);
      normalized = parsed.toString();
    } catch {
      return;
    }

    let entry = resultsMap.get(normalized);
    const isNew = !entry;
    if (!entry) {
      entry = {
        url: normalized,
        domain: matchedDomain,
        count: 0,
        anchorTexts: [],
        foundOnPages: [],
        firstSeenAt: new Date().toISOString(),
      };
      resultsMap.set(normalized, entry);
    }

    entry.count += 1;
    if (anchorText && !entry.anchorTexts.includes(anchorText)) {
      entry.anchorTexts.push(anchorText);
    }
    if (!entry.foundOnPages.includes(pageUrl)) {
      entry.foundOnPages.push(pageUrl);
    }

    if (isNew) {
      emit({ type: "match", item: { ...entry } });
    }
  }

  async function scanPaginatedThread(threadStartUrl) {
    const queue = [normalizePageUrl(threadStartUrl)];
    const queuedSet = new Set(queue);
    let pagesInThread = 0;

    while (queue.length > 0 && pagesInThread < maxPagesPerSeed) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const currentUrl = queue.shift();
      if (visitedPages.has(currentUrl)) continue;
      visitedPages.add(currentUrl);
      pagesInThread += 1;

      if (pagesScanned > 0 && delayMs > 0) {
        await sleep(delayMs, signal);
      }

      emit({
        type: "status",
        message: `Scanning page ${pagesInThread}: ${currentUrl}`,
        currentUrl,
        pagesScanned,
      });

      let pageRes;
      try {
        pageRes = await fetcher(currentUrl, {
          timeoutMs,
          userAgent: options.userAgent,
          cookie: options.cookie,
          signal,
        });
      } catch (err) {
        if (err?.name === "AbortError" && signal?.aborted) throw err;
        const formatted = formatFetchError(currentUrl, err, { timeoutMs });
        errors.push({ url: currentUrl, error: formatted.message, hint: formatted.hint, code: formatted.code });
        emit({ type: "error", url: currentUrl, message: formatted.message, hint: formatted.hint, code: formatted.code });
        continue;
      }

      pagesScanned += 1;
      if (!pageRes.ok) {
        const formatted = formatHttpError(currentUrl, pageRes.status);
        errors.push({ url: currentUrl, error: formatted.message, hint: formatted.hint, code: formatted.code });
        emit({ type: "error", url: currentUrl, message: formatted.message, hint: formatted.hint, code: formatted.code });
        continue;
      }

      if (!pageRes.html) {
        emit({
          type: "page",
          url: currentUrl,
          pagesScanned,
          matchesTotal: resultsMap.size,
          note: "Skipped non-HTML response",
        });
        continue;
      }

      const baseUrl = pageRes.finalUrl || currentUrl;
      const anchors = extractAnchors(pageRes.html, baseUrl);

      for (const anchor of anchors) {
        recordMatch(anchor.url, anchor.text, baseUrl);
        if (isThreadPaginationAnchor(anchor, threadStartUrl)) {
          const nextNorm = normalizePageUrl(anchor.url);
          if (!visitedPages.has(nextNorm) && !queuedSet.has(nextNorm)) {
            queuedSet.add(nextNorm);
            queue.push(nextNorm);
          }
        }
      }

      if (includePlainTextUrls) {
        const plainUrls = extractPlainTextUrls(pageRes.html);
        for (const plainUrl of plainUrls) {
          recordMatch(plainUrl, "", baseUrl);
        }
      }

      emit({
        type: "page",
        url: baseUrl,
        pagesScanned,
        matchesTotal: resultsMap.size,
        queuedRemaining: queue.length,
      });
    }
  }

  async function scanForumIndexAndThreads(indexSeedUrl) {
    const indexQueue = [normalizePageUrl(indexSeedUrl)];
    const indexQueued = new Set(indexQueue);
    const maxIndexPages = Math.min(10, maxPagesPerSeed);
    const discoveredThreads = new Set();
    let indexPagesScanned = 0;

    while (indexQueue.length > 0 && indexPagesScanned < maxIndexPages) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const currentIndexUrl = indexQueue.shift();
      if (visitedPages.has(currentIndexUrl)) continue;
      visitedPages.add(currentIndexUrl);
      indexPagesScanned += 1;

      if (pagesScanned > 0 && delayMs > 0) {
        await sleep(delayMs, signal);
      }

      emit({
        type: "status",
        message: `Discovering threads on index page ${indexPagesScanned}: ${currentIndexUrl}`,
        currentUrl: currentIndexUrl,
        pagesScanned,
      });

      let res;
      try {
        res = await fetcher(currentIndexUrl, {
          timeoutMs,
          userAgent: options.userAgent,
          cookie: options.cookie,
          signal,
        });
      } catch (err) {
        if (err?.name === "AbortError" && signal?.aborted) throw err;
        const formatted = formatFetchError(currentIndexUrl, err, { timeoutMs });
        errors.push({ url: currentIndexUrl, error: formatted.message, hint: formatted.hint, code: formatted.code });
        emit({ type: "error", url: currentIndexUrl, message: formatted.message, hint: formatted.hint, code: formatted.code });
        continue;
      }

      pagesScanned += 1;
      if (!res.ok) {
        const formatted = formatHttpError(currentIndexUrl, res.status);
        errors.push({ url: currentIndexUrl, error: formatted.message, hint: formatted.hint, code: formatted.code });
        emit({ type: "error", url: currentIndexUrl, message: formatted.message, hint: formatted.hint, code: formatted.code });
        continue;
      }
      if (!res.html) continue;

      const baseUrl = res.finalUrl || currentIndexUrl;
      const anchors = extractAnchors(res.html, baseUrl);

      for (const anchor of anchors) {
        recordMatch(anchor.url, anchor.text, baseUrl);
        if (isThreadPaginationAnchor(anchor, indexSeedUrl)) {
          const nextIdx = normalizePageUrl(anchor.url);
          if (!visitedPages.has(nextIdx) && !indexQueued.has(nextIdx)) {
            indexQueued.add(nextIdx);
            indexQueue.push(nextIdx);
          }
        }
      }

      if (includePlainTextUrls) {
        for (const plainUrl of extractPlainTextUrls(res.html)) {
          recordMatch(plainUrl, "", baseUrl);
        }
      }

      const foundThreads = discoverThreadUrls(anchors, baseUrl);
      for (const threadUrl of foundThreads) {
        if (discoveredThreads.size >= maxThreads) break;
        discoveredThreads.add(threadUrl);
      }

      emit({
        type: "page",
        url: baseUrl,
        pagesScanned,
        matchesTotal: resultsMap.size,
        discoveredThreads: discoveredThreads.size,
      });
    }

    for (const threadUrl of discoveredThreads) {
      await scanPaginatedThread(threadUrl);
    }
  }

  let aborted = false;
  try {
    for (const seedUrl of seedUrls) {
      if (discoverThreads) {
        await scanForumIndexAndThreads(seedUrl);
      } else {
        await scanPaginatedThread(seedUrl);
      }
    }

    if (deepInspect && resultsMap.size > 0) {
      let inspectIdx = 0;
      const totalToInspect = resultsMap.size;
      for (const entry of resultsMap.values()) {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        inspectIdx += 1;
        if (delayMs > 0) {
          await sleep(delayMs, signal);
        }
        emit({
          type: "status",
          message: `Inspecting shared URL (${inspectIdx}/${totalToInspect}): ${entry.url}`,
          currentUrl: entry.url,
          pagesScanned,
        });

        const inspection = await inspectTargetUrl(entry.url, {
          fetcher,
          timeoutMs,
          userAgent: options.userAgent,
          cookie: options.cookie,
          signal,
          delayMs,
          maxGalleryPages,
          maxGalleryItems,
          sleep,
          emit,
        });

        entry.inspection = inspection;
        if (inspection.status === "error" && inspection.error) {
          errors.push({
            url: entry.url,
            error: `Inspection failed: ${inspection.error}`,
            hint: inspection.hint || "",
            code: inspection.code || "",
          });
          emit({
            type: "error",
            url: entry.url,
            message: `Inspection failed on ${entry.url}: ${inspection.error}`,
            hint: inspection.hint || "",
            code: inspection.code || "",
          });
        }
        emit({ type: "inspect", item: { ...entry } });
      }
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      aborted = true;
    } else {
      throw err;
    }
  }

  const results = [...resultsMap.values()];
  const totalItemsExtracted = results.reduce(
    (sum, entry) => sum + (entry.inspection?.items?.length || 0),
    0
  );
  const summary = {
    aborted,
    deepInspect,
    seedUrls,
    targetDomains,
    pagesScanned,
    uniqueUrlsFound: results.length,
    totalItemsExtracted,
    errors,
    results,
  };

  emit({ type: "done", summary });
  return summary;
}
