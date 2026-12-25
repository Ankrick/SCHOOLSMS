// The guardian's Facebook link (stored as parentFacebook): where finance sends the invoice.
const FB_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.me|m\.me|messenger\.com)$/i;

// A safe address to open, or null when the text is not a Facebook or Messenger link. Older
// records may hold a plain name here, and only links to Facebook itself are made clickable.
export function fbUrl(value) {
  const text = (value || "").trim();
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!FB_HOST.test(url.hostname) || url.username || url.password) return null;
    url.protocol = "https:";
    return url.href;
  } catch {
    return null;
  }
}

export function FbLink({ value, label = "Open Facebook ↗" }) {
  const text = (value || "").trim();
  if (!text) return null;
  const url = fbUrl(text);
  if (!url) return <span style={{ overflowWrap: "anywhere" }}>{text}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={text} style={{ color: "#1565C0", fontWeight: 600 }}>
      {label}
    </a>
  );
}
