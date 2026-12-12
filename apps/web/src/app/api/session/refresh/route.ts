import type { NextRequest } from 'next/server';
import { COOKIE, upstream, withSession } from '@/lib/bff';
export async function POST(req: NextRequest) {
  const rt = req.cookies.get(COOKIE)?.value;
  if (!rt) return Response.json({ accessToken: null }); // anonymous visitor: not an error
  const r = await upstream('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: rt }), forwardFor: req });
  if (r.status !== 200) return withSession(r.json, null, 401); // rotation failure / reuse => clear cookie
  return withSession({ accessToken: r.json.data.accessToken }, r.json.data.refreshToken);
}
