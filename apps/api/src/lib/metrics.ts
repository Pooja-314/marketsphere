// Minimal Prometheus exposition without extra dependencies.
const counters = new Map<string, number>();
const hist = new Map<string, { buckets: number[]; counts: number[]; sum: number; count: number }>();
const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

const key = (name: string, labels: Record<string, string | number> = {}) =>
  `${name}{${Object.entries(labels).map(([k, v]) => `${k}="${String(v).replace(/"/g, '')}"`).join(',')}}`;

export function inc(name: string, labels?: Record<string, string | number>, by = 1) {
  const k = key(name, labels); counters.set(k, (counters.get(k) ?? 0) + by);
}
export function observe(name: string, labels: Record<string, string | number>, seconds: number) {
  const k = key(name, labels);
  const h = hist.get(k) ?? { buckets: BUCKETS, counts: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => { if (seconds <= b) h.counts[i]++; });
  h.sum += seconds; h.count++; hist.set(k, h);
}
export function render() {
  const lines: string[] = [];
  for (const [k, v] of counters) lines.push(`${k} ${v}`);
  for (const [k, h] of hist) {
    const [name, rest] = [k.slice(0, k.indexOf('{')), k.slice(k.indexOf('{') + 1, -1)];
    const sep = rest ? ',' : '';
    h.buckets.forEach((b, i) => lines.push(`${name}_bucket{${rest}${sep}le="${b}"} ${h.counts[i]}`));
    lines.push(`${name}_bucket{${rest}${sep}le="+Inf"} ${h.count}`, `${name}_sum{${rest}} ${h.sum}`, `${name}_count{${rest}} ${h.count}`);
  }
  return lines.join('\n') + '\n';
}
