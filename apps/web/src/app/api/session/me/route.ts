import type { NextRequest } from 'next/server';
import { upstream } from '@/lib/bff';
export async function GET(req: NextRequest) {
  const r = await upstream('/auth/me', { headers: { Authorization: req.headers.get('authorization') ?? '' } });
  return Response.json(r.status === 200 ? { user: r.json.data } : r.json, { status: r.status });
}
