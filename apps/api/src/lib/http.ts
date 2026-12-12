import type { Request, Response, NextFunction, RequestHandler } from 'express';

export const ok = (res: Response, data: unknown, status = 200, meta?: Record<string, unknown>) =>
  res.status(status).json(meta ? { data, meta } : { data });

/** Wrap async handlers so rejections reach the error middleware. */
export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export const pageMeta = (page: number, pageSize: number, total: number) => ({
  page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize))
});
