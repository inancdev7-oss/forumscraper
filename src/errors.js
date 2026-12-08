/**
 * Format low-level Node fetch/network errors with root-cause codes and actionable resolution hints.
 */
export function formatFetchError(url, err, { timeoutMs } = {}) {
  const cause = err?.cause;
  const code = String(cause?.code || err?.code || "").toUpperCase();
  const rawMessage = cause?.message || err?.message || String(err);
  const hostname = cause?.hostname || (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();

  let detail = rawMessage;
  if (code && !rawMessage.includes(code)) {
    detail = `${code}: ${rawMessage}`;
  }

  let hint = "Check the URL, your network connection, and whether the site blocks automated requests.";

  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    hint = `DNS lookup failed for "${hostname}". Verify the domain spelling, internet connection, VPN, or DNS settings.`;
  } else if (code === "ECONNREFUSED") {
    hint = `Connection refused by "${hostname}". The server may be offline, blocking the port, or unreachable from this network.`;
  } else if (
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    /timeout/i.test(rawMessage)
  ) {
    hint = `Request timed out${timeoutMs ? ` (${timeoutMs} ms)` : ""}. The target server is slow, overloaded, or silently dropping connections; try increasing delay or checking VPN/proxy access.`;
  } else if (
    code.includes("CERT") ||
    code.includes("SSL") ||
    code.includes("TLS") ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    hint = `TLS/SSL certificate validation failed for "${hostname}". Check system clock, corporate proxy/antivirus HTTPS inspection, or whether the site's certificate is expired/self-signed.`;
  } else if (code === "ECONNRESET" || code === "UND_ERR_SOCKET" || /socket/i.test(rawMessage)) {
    hint = `Connection was reset by "${hostname}". This often indicates anti-bot filtering or rate limiting; try increasing Request Delay (ms) or providing a browser Cookie header.`;
  } else if (code === "ERR_INVALID_URL") {
    hint = `The URL "${url}" is malformed. Make sure it starts with http:// or https://.`;
  }

  return {
    code: code || "FETCH_ERROR",
    message: `Failed to fetch ${url} (${detail})`,
    hint,
  };
}

/**
 * Format non-2xx HTTP status errors with actionable resolution hints.
 */
export function formatHttpError(url, status) {
  let hint = "Check whether the URL is accessible in your browser.";

  if (status === 401 || status === 403) {
    hint =
      "Access denied (often login-required, Cloudflare, or bot protection). Copy your authenticated browser Cookie header into 'Optional Cookie Header' and increase Request Delay, or verify the page does not require a JS/CAPTCHA challenge.";
  } else if (status === 404 || status === 410) {
    hint = "Page not found or removed. Verify the exact URL works in your browser.";
  } else if (status === 429) {
    hint = "Rate limited (HTTP 429). Increase 'Request Delay (ms)' (e.g., 1500–3000 ms) and retry.";
  } else if (status >= 500) {
    hint = `Remote server returned ${status}. The target forum/host may be temporarily down or overloaded.`;
  }

  return {
    code: `HTTP_${status}`,
    message: `HTTP ${status} while fetching ${url}`,
    hint,
  };
}
