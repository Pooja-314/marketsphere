import type { NextRequest } from 'next/server';
import { upstream, withSession } from '@/lib/bff';
export async function POST(req: NextRequest) {
  const r = await upstream('/auth/register', { method: 'POST', body: JSON.stringify(await req.json().catch(() => ({}))), forwardFor: req });
  if (r.status !== 201) return Response.json(r.json, { status: r.status });
  return withSession({ user: r.json.data.user, accessToken: r.json.data.accessToken }, r.json.data.refreshToken, 201);
}
