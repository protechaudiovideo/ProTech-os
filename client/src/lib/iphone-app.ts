// The iPhone app appends this product token to its WKWebView user agent.
// Presentation only. This identifies a shell, never a user or permission.
export function isIPhoneApp() {
  return /(?:^|\s)ProTechOS-iPhone\/\d+(?:\.\d+)*(?:\s|$)/.test(navigator.userAgent);
}
