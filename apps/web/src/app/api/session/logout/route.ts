import type { NextRequest } from 'next/server';
import { COOKIE, upstream, withSession } from '@/lib/bff';
export async function POST(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (auth) await upstream('/auth/logout', { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify({ refreshToken: req.cookies.get(COOKIE)?.value }) }).catch(() => undefined);
  return withSession({ loggedOut: true }, null);
}
