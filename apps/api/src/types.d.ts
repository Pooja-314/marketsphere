import type { Role } from '@marketsphere/shared';
declare global {
  namespace Express {
    interface Request {
      id: string;
      user?: { id: string; role: Role; sellerId: string | null; jti: string; exp: number; token: string };
      rawBody?: Buffer;
    }
  }
}
export {};
