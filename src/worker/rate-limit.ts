export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

interface Bucket {
  start: number;
  count: number;
}

/**
 * Small fixed-window limiter kept per Worker isolate. It stops accidental
 * double-submits and casual abuse; Cloudflare's edge rate limiting should sit
 * in front of it for hard guarantees across isolates.
 */
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;

export function checkRateLimit(
  key: string,
  max: number,
  windowSeconds: number,
  now: number = Date.now(),
): RateLimitResult {
  const windowMs = windowSeconds * 1000;

  if (buckets.size > MAX_BUCKETS) {
    for (const [bucketKey, bucket] of buckets) {
      if (now - bucket.start >= windowMs) buckets.delete(bucketKey);
    }
  }

  const existing = buckets.get(key);
  if (!existing || now - existing.start >= windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, max - 1) };
  }

  if (existing.count >= max) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - existing.start)) / 1000)),
      remaining: 0,
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, max - existing.count) };
}

export function resetRateLimit(key: string): void {
  buckets.delete(key);
}

export function resetRateLimits(): void {
  buckets.clear();
}
