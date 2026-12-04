export function matchesStripeCheckoutSessionId(value: string): boolean {
  return /^cs_[A-Za-z0-9_]{1,240}$/u.test(value);
}

function parseCheckoutUrl(value: string): URL | null {
  const parsed = new URL(value);
  return parsed.origin === "https://checkout.stripe.com" ? parsed : null;
}

/** Check an API response while preserving its original string. */
export function isCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return parseCheckoutUrl(value) !== null;
  } catch {
    return false;
  }
}

/** Return the URL suitable for navigation. */
export function safeCheckoutUrl(value: string): string | null {
  try {
    const parsed = parseCheckoutUrl(value);
    return parsed === null ? null : parsed.href;
  } catch {
    return null;
  }
}
