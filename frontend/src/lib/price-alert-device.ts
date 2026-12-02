export function pushSupported() {
  return window.isSecureContext && "serviceWorker" in navigator &&
    "PushManager" in window && "Notification" in window;
}

export function applicationServerKey(encoded: string) {
  const bytes = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bytes, (ch) => ch.charCodeAt(0));
}

export async function inspectPushDevice() {
  await navigator.serviceWorker.register("/price-alerts-sw.js", { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  let fingerprint: string | null = null;
  if (subscription) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscription.endpoint));
    fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return { registration, subscription, fingerprint };
}
