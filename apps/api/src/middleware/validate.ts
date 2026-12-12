import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
/** Parse & replace body/query with the validated (and coerced/trimmed) value. */
export const validate = (schema: ZodTypeAny, where: 'body' | 'query' = 'body'): RequestHandler => (req, _res, next) => {
  const r = schema.safeParse(req[where]);
  if (!r.success) return next(r.error);
  if (where === 'query') Object.defineProperty(req, 'query', { value: r.data, writable: true });
  else req.body = r.data;
  next();
};
