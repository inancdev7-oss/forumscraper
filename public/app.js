(() => {
  const scrapeForm = document.getElementById("scrapeForm");
  const urlsInput = document.getElementById("urlsInput");
  const domainsInput = document.getElementById("domainsInput");
  const maxPagesInput = document.getElementById("maxPagesInput");
  const delayInput = document.getElementById("delayInput");
  const maxThreadsInput = document.getElementById("maxThreadsInput");
  const cookieInput = document.getElementById("cookieInput");

  const subdomainsChk = document.getElementById("subdomainsChk");
  const plaintextChk = document.getElementById("plaintextChk");
  const unwrapChk = document.getElementById("unwrapChk");
  const discoverThreadsChk = document.getElementById("discoverThreadsChk");

  const startBtn = document.getElementById("startBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  const statusBadge = document.getElementById("statusBadge");

  const pagesScannedVal = document.getElementById("pagesScannedVal");
  const urlsFoundVal = document.getElementById("urlsFoundVal");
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

  function renderTable() {
    const query = filterInput.value.trim().toLowerCase();
    const filtered = query
      ? results.filter(
          (item) =>
            item.url.toLowerCase().includes(query) ||
            item.domain.toLowerCase().includes(query) ||
            (item.anchorTexts || []).some((t) => t.toLowerCase().includes(query))
        )
      : results;

    resultsBody.innerHTML = "";
    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      tr.className = "empty-row";
      const td = document.createElement("td");
      td.colSpan = 5;
      td.textContent = results.length === 0 ? "No matching URLs found yet." : "No URLs match your filter.";
      tr.appendChild(td);
      resultsBody.appendChild(tr);
      return;
    }

    for (const item of filtered) {
      const tr = document.createElement("tr");

      const urlTd = document.createElement("td");
      const link = document.createElement("a");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = item.url;
      urlTd.appendChild(link);

      const domainTd = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = "domain-tag";
      badge.textContent = item.domain;
      domainTd.appendChild(badge);

      const hitsTd = document.createElement("td");
      hitsTd.textContent = String(item.count || 1);

      const textTd = document.createElement("td");
      textTd.textContent = (item.anchorTexts || []).slice(0, 3).join(" | ") || "—";

      const pagesTd = document.createElement("td");
      const pages = item.foundOnPages || [];
      if (pages.length > 0) {
        const pageLink = document.createElement("a");
        pageLink.href = pages[0];
        pageLink.target = "_blank";
        pageLink.rel = "noopener noreferrer";
        pageLink.textContent = pages.length > 1 ? `${pages[0]} (+${pages.length - 1})` : pages[0];
        pagesTd.appendChild(pageLink);
      } else {
        pagesTd.textContent = "—";
      }

      tr.append(urlTd, domainTd, hitsTd, textTd, pagesTd);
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
    errorsCountVal.textContent = "0";
    renderTable();
    setExportButtonsEnabled(false);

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
          maxThreads: Number(maxThreadsInput.value) || 30,
          cookie: cookieInput.value.trim(),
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
          appendLog(`Match [${msg.item.domain}]: ${msg.item.url}`, "match");
          renderTable();
        } else if (msg.type === "error") {
          errorCount += 1;
          errorsCountVal.textContent = String(errorCount);
          appendLog(msg.message, "error");
        } else if (msg.type === "fatal") {
          appendLog(`Fatal error: ${msg.message}`, "error");
          finishUi("error", "Error");
        } else if (msg.type === "done") {
          const s = msg.summary;
          results = s.results || [];
          pagesScannedVal.textContent = String(s.pagesScanned);
          urlsFoundVal.textContent = String(s.uniqueUrlsFound);
          errorsCountVal.textContent = String((s.errors || []).length);
          renderTable();
          appendLog(
            s.aborted
              ? `Scan stopped by user. Pages scanned: ${s.pagesScanned}, unique URLs: ${s.uniqueUrlsFound}.`
              : `Completed! Pages scanned: ${s.pagesScanned}, unique URLs: ${s.uniqueUrlsFound}.`
          );
          finishUi(s.aborted ? "aborted" : "done", s.aborted ? "Stopped" : "Completed");
        }
      };

      stream.onerror = () => {
        if (statusBadge.dataset.state === "running") {
          appendLog("Lost connection to scan stream.", "error");
          finishUi("error", "Disconnected");
        }
      };
    } catch (err) {
      appendLog(err.message, "error");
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
    const text = results.map((r) => r.url).join("\n");
    await navigator.clipboard.writeText(text);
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
