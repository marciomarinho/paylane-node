/** Minor units (cents) as a plain amount. Money is integer minor units end to end. */
export function amount(minor: number): string {
  return new Intl.NumberFormat('en-AU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    // Normalise -0 so we never render "-0.00".
  }).format(minor === 0 ? 0 : minor / 100);
}

export function money(minor: number, currency = 'AUD'): string {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(
    minor === 0 ? 0 : minor / 100,
  );
}

/** `pay_6d2d5a5e` — a stable short handle for a UUID, as it appears in the services' logs. */
export function shortId(id: string, prefix = ''): string {
  return `${prefix}${id.replace(/-/g, '').slice(0, 8)}`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return '';
  }
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) {
    return seconds < 5 ? 'just now' : `${String(seconds)}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${String(minutes)}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${String(hours)}h ago`;
  }
  return `${String(Math.floor(hours / 24))}d ago`;
}

export function clockTime(date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
