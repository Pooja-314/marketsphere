import { describe, it, expect } from 'vitest';
import type { Router } from 'express';
import { openapi } from '../src/app.js';
import * as mods from './routers.js';

/** Fails CI when a route is added without documenting it (or the spec documents a route that doesn't exist). */
function routes(router: Router, prefix: string) {
  const out: string[] = [];
  for (const layer of (router as any).stack) {
    if (!layer.route) continue;
    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    for (const p of paths) for (const m of Object.keys(layer.route.methods)) out.push(`${m} ${prefix}${p.replace(/:(\w+)/g, '{$1}')}`);
  }
  return out;
}
describe('OpenAPI contract coverage', () => {
  const implemented = new Set([...routes(mods.authRouter, '/api/v1/auth'), ...mods.others.flatMap((r) => routes(r, '/api/v1'))]);
  const documented = new Set(Object.entries(openapi.paths as Record<string, Record<string, unknown>>).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m} ${p}`)).filter((k) => k.includes('/api/v1/')));
  it('every implemented route is documented', () => expect([...implemented].filter((r) => !documented.has(r))).toEqual([]));
  it('every documented route is implemented', () => expect([...documented].filter((r) => !implemented.has(r))).toEqual([]));
});
