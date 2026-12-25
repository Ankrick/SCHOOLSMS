// One HTTP helper for the outside services: a timeout, and errors that say whether retrying
// could help (network, 429, 5xx) without ever echoing keys.
class ServiceError extends Error {
  constructor(message, { status = 0, transient = false, detail = "" } = {}) {
    super(message);
    this.status = status;
    this.transient = transient;
    this.detail = detail;
  }
}

async function request(service, url, { method = "GET", headers = {}, body, timeoutMs = 120000, raw = false } = {}) {
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs), ...(body && typeof body.pipe === "function" ? { duplex: "half" } : {}) });
  } catch (err) {
    throw new ServiceError(`${service} could not be reached`, { transient: true, detail: err.message });
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ServiceError(`${service} returned ${res.status}`, {
      status: res.status,
      transient: res.status === 429 || res.status >= 500,
      detail: text.slice(0, 2000),
    });
  }
  return raw ? res : res.json();
}

module.exports = { request, ServiceError };
