(() => {
  const scrapeForm = document.getElementById("scrapeForm");
  const urlsInput = document.getElementById("urlsInput");
  const domainsInput = document.getElementById("domainsInput");
  const maxPagesInput = document.getElementById("maxPagesInput");
  const delayInput = document.getElementById("delayInput");
  const maxGalleryPagesInput = document.getElementById("maxGalleryPagesInput");
  const maxGalleryItemsInput = document.getElementById("maxGalleryItemsInput");
  const maxThreadsInput = document.getElementById("maxThreadsInput");
  const cookieInput = document.getElementById("cookieInput");

  const deepInspectChk = document.getElementById("deepInspectChk");
  const subdomainsChk = document.getElementById("subdomainsChk");
  const plaintextChk = document.getElementById("plaintextChk");
  const unwrapChk = document.getElementById("unwrapChk");
  const discoverThreadsChk = document.getElementById("discoverThreadsChk");

  const startBtn = document.getElementById("startBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  const statusBadge = document.getElementById("statusBadge");

  const pagesScannedVal = document.getElementById("pagesScannedVal");
  const urlsFoundVal = document.getElementById("urlsFoundVal");
  const itemsExtractedVal = document.getElementById("itemsExtractedVal");
  const errorsCountVal = document.getElementById("errorsCountVal");

  const filterInput = document.getElementById("filterInput");
  const resultsBody = document.getElementById("resultsBody");
  const copyBtn = document.getElementById("copyBtn");
  const exportTxtBtn = document.getElementById("exportTxtBtn");
  const exportCsvBtn = document.getElementById("exportCsvBtn");
  const exportJsonBtn = document.getElementById("exportJsonBtn");

  const logFeed = document.getElementById("logFeed");
  const clearLogBtn = document.getElementById("clearLogBtn");

  let activeJobId = null;
  let activeStream = null;
  let results = [];
  let errorCount = 0;

  function setStatus(state, text) {
    statusBadge.dataset.state = state;
    statusBadge.textContent = text;
  }

  function appendLog(text, kind = "info") {
    const line = document.createElement("div");
    line.className = `log-line ${kind}`;
    const time = new Date().toLocaleTimeString();
    line.textContent = `[${time}] ${text}`;
    logFeed.appendChild(line);
    logFeed.scrollTop = logFeed.scrollHeight;
  }

  function setExportButtonsEnabled(enabled) {
    copyBtn.disabled = !enabled;
    exportTxtBtn.disabled = !enabled;
    exportCsvBtn.disabled = !enabled;
    exportJsonBtn.disabled = !enabled;
  }

  function totalExtractedCount() {
    return results.reduce((sum, r) => sum + (r.inspection?.items?.length || 0), 0);
  }

  function createItemCard(item) {
    const card = document.createElement("div");
    card.className = "item-card";

    const header = document.createElement("div");
    header.className = "item-header";

    const typeTag = document.createElement("span");
    typeTag.className = "media-tag";
    typeTag.textContent = item.mediaType || "file";
    header.appendChild(typeTag);

    const titleSpan = document.createElement("span");
    titleSpan.className = "item-title";
    titleSpan.textContent = item.pageTitle || item.itemUrl;
    header.appendChild(titleSpan);

    const chips = [
      item.duration,
      item.dimensions,
      item.fileSize,
      item.author ? `by ${item.author}` : null,
      item.mimeType,
    ].filter(Boolean);

    for (const chipText of chips) {
      const chip = document.createElement("span");
      chip.className = "meta-chip";
      chip.textContent = chipText;
      header.appendChild(chip);
    }

    card.appendChild(header);

    if (item.description) {
      const desc = document.createElement("div");
      desc.className = "item-desc";
      desc.textContent =
        item.description.length > 180 ? `${item.description.slice(0, 180)}...` : item.description;
      card.appendChild(desc);
    }

    if (item.tags && item.tags.length > 0) {
      const tagsRow = document.createElement("div");
      tagsRow.className = "item-header";
      for (const t of item.tags.slice(0, 8)) {
        const chip = document.createElement("span");
        chip.className = "meta-chip";
        chip.textContent = `#${t}`;
        tagsRow.appendChild(chip);
      }
      card.appendChild(tagsRow);
    }

    const linksDiv = document.createElement("div");
    linksDiv.className = "item-links";

    const pageRow = document.createElement("div");
    pageRow.textContent = "Page: ";
    const pageA = document.createElement("a");
    pageA.href = item.itemUrl;
    pageA.target = "_blank";
    pageA.rel = "noopener noreferrer";
    pageA.textContent = item.itemUrl;
    pageRow.appendChild(pageA);
    linksDiv.appendChild(pageRow);

    for (const mUrl of (item.mediaUrls || []).slice(0, 4)) {
      const mediaRow = document.createElement("div");
      mediaRow.textContent = "Media: ";
      const mediaA = document.createElement("a");
      mediaA.href = mUrl;
      mediaA.target = "_blank";
      mediaA.rel = "noopener noreferrer";
      mediaA.textContent = mUrl;
      mediaRow.appendChild(mediaA);
      linksDiv.appendChild(mediaRow);
    }

    if (item.posterUrl) {
      const posterRow = document.createElement("div");
      posterRow.textContent = "Poster: ";
      const posterA = document.createElement("a");
      posterA.href = item.posterUrl;
      posterA.target = "_blank";
      posterA.rel = "noopener noreferrer";
      posterA.textContent = item.posterUrl;
      posterRow.appendChild(posterA);
      linksDiv.appendChild(posterRow);
    }

    card.appendChild(linksDiv);
    return card;
  }

  function matchesFilter(entry, query) {
    if (!query) return true;
    const haystacks = [
      entry.url,
      entry.domain,
      ...(entry.anchorTexts || []),
      entry.inspection?.pageTitle || "",
      entry.inspection?.description || "",
      entry.inspection?.kind || "",
    ];

    for (const item of entry.inspection?.items || []) {
      haystacks.push(
        item.itemUrl || "",
        item.pageTitle || "",
        item.mediaType || "",
        item.description || "",
        item.author || "",
        ...(item.tags || []),
        ...(item.mediaUrls || [])
      );
    }

    return haystacks.some((h) => String(h).toLowerCase().includes(query));
  }

  function renderTable() {
    const query = filterInput.value.trim().toLowerCase();
    const filtered = results.filter((entry) => matchesFilter(entry, query));

    resultsBody.innerHTML = "";
    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      tr.className = "empty-row";
      const td = document.createElement("td");
      td.colSpan = 3;
      td.textContent = results.length === 0 ? "No matching URLs found yet." : "No results match your filter.";
      tr.appendChild(td);
      resultsBody.appendChild(tr);
      return;
    }

    for (const entry of filtered) {
      const tr = document.createElement("tr");

      // Col 1: Shared URL + domain + forum page links
      const sharedTd = document.createElement("td");
      const link = document.createElement("a");
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = entry.url;
      sharedTd.appendChild(link);

      const subMeta = document.createElement("div");
      subMeta.className = "sub-meta";

      const badgeRow = document.createElement("div");
      const domainBadge = document.createElement("span");
      domainBadge.className = "domain-tag";
      domainBadge.textContent = `${entry.domain} • ${entry.count || 1}x`;
      badgeRow.appendChild(domainBadge);
      subMeta.appendChild(badgeRow);

      if (entry.anchorTexts && entry.anchorTexts.length > 0) {
        const anchorDiv = document.createElement("div");
        anchorDiv.textContent = `Anchor: ${entry.anchorTexts.slice(0, 2).join(" | ")}`;
        subMeta.appendChild(anchorDiv);
      }

      if (entry.foundOnPages && entry.foundOnPages.length > 0) {
        const forumDiv = document.createElement("div");
        forumDiv.textContent = "Forum: ";
        const fLink = document.createElement("a");
        fLink.href = entry.foundOnPages[0];
        fLink.target = "_blank";
        fLink.rel = "noopener noreferrer";
        fLink.textContent =
          entry.foundOnPages.length > 1
            ? `${entry.foundOnPages[0]} (+${entry.foundOnPages.length - 1})`
            : entry.foundOnPages[0];
        forumDiv.appendChild(fLink);
        subMeta.appendChild(forumDiv);
      }

      sharedTd.appendChild(subMeta);

      // Col 2: Kind & Page Title
      const kindTd = document.createElement("td");
      const insp = entry.inspection;
      const kindTag = document.createElement("span");
      if (!insp) {
        kindTag.className = "kind-tag";
        kindTag.textContent = deepInspectChk.checked ? "Pending inspection..." : "Not inspected";
        kindTd.appendChild(kindTag);
      } else {
        kindTag.className = `kind-tag ${insp.kind}`;
        if (insp.kind === "gallery") {
          kindTag.textContent = `gallery (${insp.itemCount} items / ${insp.galleryPagesScanned} pages)`;
        } else {
          kindTag.textContent = insp.kind;
        }
        kindTd.appendChild(kindTag);

        if (insp.pageTitle) {
          const titleDiv = document.createElement("div");
          titleDiv.className = "page-title";
          titleDiv.textContent = insp.pageTitle;
          kindTd.appendChild(titleDiv);
        }
        if (insp.error) {
          const errDiv = document.createElement("div");
          errDiv.className = "sub-meta";
          errDiv.textContent = insp.error;
          kindTd.appendChild(errDiv);
        }
      }

      // Col 3: Extracted items context
      const itemsTd = document.createElement("td");
      const items = insp?.items || [];
      if (!insp) {
        itemsTd.textContent = deepInspectChk.checked ? "Waiting in queue..." : "Deep inspection disabled.";
      } else if (items.length === 0) {
        itemsTd.textContent = insp.error ? "No file context extracted." : "No individual files detected.";
      } else if (items.length === 1) {
        const list = document.createElement("div");
        list.className = "items-list";
        list.appendChild(createItemCard(items[0]));
        itemsTd.appendChild(list);
      } else {
        const details = document.createElement("details");
        details.className = "gallery-details";
        details.open = items.length <= 5;
        const summary = document.createElement("summary");
        summary.textContent = `Show ${items.length} extracted gallery files`;
        details.appendChild(summary);

        const list = document.createElement("div");
        list.className = "items-list";
        for (const item of items) {
          list.appendChild(createItemCard(item));
        }
        details.appendChild(list);
        itemsTd.appendChild(details);
      }

      tr.append(sharedTd, kindTd, itemsTd);
      resultsBody.appendChild(tr);
    }
  }

  function finishUi(state, label) {
    startBtn.disabled = false;
    cancelBtn.disabled = true;
    setStatus(state, label);
    setExportButtonsEnabled(results.length > 0 && Boolean(activeJobId));
    if (activeStream) {
      activeStream.close();
      activeStream = null;
    }
  }

  function logDetailedError(message, hint = "", rawError = null) {
    appendLog(message, "error");
    if (hint) {
      appendLog(`Resolution hint: ${hint}`, "error");
    }
    if (rawError) {
      console.error("[ForumScraper]", message, hint ? `| Hint: ${hint}` : "", rawError);
    } else {
      console.error("[ForumScraper]", message, hint ? `| Hint: ${hint}` : "");
    }
  }

  scrapeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (activeStream) {
      activeStream.close();
      activeStream = null;
    }

    results = [];
    errorCount = 0;
    pagesScannedVal.textContent = "0";
    urlsFoundVal.textContent = "0";
    itemsExtractedVal.textContent = "0";
    errorsCountVal.textContent = "0";
    renderTable();
    setExportButtonsEnabled(false);

    if (window.location.protocol === "file:") {
      logDetailedError(
        "Cannot call /api/scrape because this page was opened directly as a local file (file://).",
        'Run "npm start" inside the forumscraper folder and open http://127.0.0.1:3737 in your browser.'
      );
      finishUi("error", "Wrong URL");
      return;
    }

    startBtn.disabled = true;
    cancelBtn.disabled = false;
    setStatus("running", "Scanning...");
    appendLog("Starting forum scan...");

    try {
      const res = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          urls: urlsInput.value,
          domains: domainsInput.value,
          maxPagesPerSeed: Number(maxPagesInput.value) || 50,
          delayMs: Number(delayInput.value) || 0,
          maxGalleryPages: Number(maxGalleryPagesInput.value) || 20,
          maxGalleryItems: Number(maxGalleryItemsInput.value) || 100,
          maxThreads: Number(maxThreadsInput.value) || 30,
          cookie: cookieInput.value.trim(),
          deepInspect: deepInspectChk.checked,
          includeSubdomains: subdomainsChk.checked,
          includePlainTextUrls: plaintextChk.checked,
          unwrapRedirects: unwrapChk.checked,
          discoverThreads: discoverThreadsChk.checked,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to start scan");
      }

      activeJobId = data.jobId;
      const stream = new EventSource(`/api/jobs/${activeJobId}/stream`);
      activeStream = stream;

      stream.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "status") {
          appendLog(msg.message);
        } else if (msg.type === "page") {
          pagesScannedVal.textContent = String(msg.pagesScanned);
          urlsFoundVal.textContent = String(msg.matchesTotal);
        } else if (msg.type === "match") {
          results.push(msg.item);
          urlsFoundVal.textContent = String(results.length);
          appendLog(`Found [${msg.item.domain}]: ${msg.item.url}`, "match");
          renderTable();
        } else if (msg.type === "inspect") {
          const idx = results.findIndex((r) => r.url === msg.item.url);
          if (idx >= 0) results[idx] = msg.item;
          else results.push(msg.item);
          itemsExtractedVal.textContent = String(totalExtractedCount());
          const insp = msg.item.inspection;
          appendLog(
            `Inspected [${insp?.kind || "unknown"}] ${msg.item.url} -> ${insp?.itemCount || 0} item(s)`,
            "inspect"
          );
          renderTable();
        } else if (msg.type === "error") {
          errorCount += 1;
          errorsCountVal.textContent = String(errorCount);
          logDetailedError(msg.message, msg.hint || "");
        } else if (msg.type === "fatal") {
          logDetailedError(`Fatal error: ${msg.message}`, msg.hint || "");
          finishUi("error", "Error");
        } else if (msg.type === "done") {
          const s = msg.summary;
          results = s.results || [];
          pagesScannedVal.textContent = String(s.pagesScanned);
          urlsFoundVal.textContent = String(s.uniqueUrlsFound);
          itemsExtractedVal.textContent = String(s.totalItemsExtracted ?? totalExtractedCount());
          errorsCountVal.textContent = String((s.errors || []).length);
          renderTable();
          appendLog(
            s.aborted
              ? `Scan stopped. Forum pages: ${s.pagesScanned}, shared URLs: ${s.uniqueUrlsFound}, extracted files: ${totalExtractedCount()}.`
              : `Completed! Forum pages: ${s.pagesScanned}, shared URLs: ${s.uniqueUrlsFound}, extracted files: ${totalExtractedCount()}.`
          );
          finishUi(s.aborted ? "aborted" : "done", s.aborted ? "Stopped" : "Completed");
        }
      };

      stream.onerror = () => {
        if (statusBadge.dataset.state === "running") {
          logDetailedError(
            `Lost SSE stream connection to ${window.location.origin}/api/jobs/${activeJobId}/stream.`,
            'Check whether "npm start" is still running in your terminal and inspect terminal logs for errors.'
          );
          finishUi("error", "Disconnected");
        }
      };
    } catch (err) {
      const isNetworkFailure =
        err?.name === "TypeError" && /failed to fetch|networkerror|load failed/i.test(err.message || "");
      const detail = isNetworkFailure
        ? `Could not reach backend server at ${window.location.origin}/api/scrape (${err.message}).`
        : err.message || String(err);
      const hint = isNetworkFailure
        ? '1) Ensure "npm start" is running in forumscraper/. 2) If you pulled or edited code, restart "npm start". 3) Open http://127.0.0.1:3737 (not file://) and check your terminal for port/startup errors.'
        : "Check your input URLs/domains and inspect the terminal console for full details.";
      logDetailedError(detail, hint, err);
      finishUi("error", "Failed");
    }
  });

  cancelBtn.addEventListener("click", async () => {
    if (!activeJobId) return;
    cancelBtn.disabled = true;
    appendLog("Stopping scan...");
    await fetch(`/api/jobs/${activeJobId}/cancel`, { method: "POST" }).catch(() => {});
  });

  filterInput.addEventListener("input", renderTable);

  copyBtn.addEventListener("click", async () => {
    const urls = new Set();
    for (const r of results) {
      const items = r.inspection?.items || [];
      if (items.length === 0) {
        urls.add(r.url);
      } else {
        for (const item of items) {
          if (item.mediaUrls && item.mediaUrls.length > 0) {
            item.mediaUrls.forEach((u) => urls.add(u));
          } else {
            urls.add(item.itemUrl || r.url);
          }
        }
      }
    }
    await navigator.clipboard.writeText([...urls].join("\n"));
    const prev = copyBtn.textContent;
    copyBtn.textContent = "Copied!";
    setTimeout(() => {
      copyBtn.textContent = prev;
    }, 1500);
  });

  function downloadExport(format) {
    if (!activeJobId) return;
    window.location.href = `/api/jobs/${activeJobId}/export?format=${encodeURIComponent(format)}`;
  }

  exportTxtBtn.addEventListener("click", () => downloadExport("txt"));
  exportCsvBtn.addEventListener("click", () => downloadExport("csv"));
  exportJsonBtn.addEventListener("click", () => downloadExport("json"));
  clearLogBtn.addEventListener("click", () => {
    logFeed.innerHTML = "";
  });
})();
