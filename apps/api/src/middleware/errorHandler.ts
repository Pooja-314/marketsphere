import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/** Single error contract: { error: { code, message, details?, requestId } }. No stack traces leak. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let status = 500, code = 'INTERNAL_ERROR', message = 'Something went wrong. Please try again.', details: unknown;
  if (err instanceof AppError) ({ status, code, message, details } = err);
  else if (err instanceof ZodError) {
    status = 422; code = 'VALIDATION_FAILED'; message = 'Request validation failed';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (err?.type === 'entity.parse.failed') { status = 400; code = 'MALFORMED_JSON'; message = 'Malformed JSON body'; }
  else if (err?.type === 'entity.too.large') { status = 413; code = 'PAYLOAD_TOO_LARGE'; message = 'Request body too large'; }
  else if (err?.code === 'LIMIT_FILE_SIZE') { status = 413; code = 'FILE_TOO_LARGE'; message = 'File exceeds the 5 MB limit'; }
  else if (err?.code === '23505') { status = 409; code = 'DUPLICATE'; message = 'A record with these details already exists'; }
  else if (err?.code === '23514') { status = 409; code = 'CONSTRAINT_VIOLATION'; message = 'The operation would violate a data integrity rule'; }
  else if (err?.code === '23503') { status = 422; code = 'INVALID_REFERENCE'; message = 'Referenced record does not exist'; }
  else if (err?.code === '22P02') { status = 400; code = 'INVALID_ID'; message = 'Malformed identifier'; }

  const log = { requestId: req.id, code, status, path: req.path, userId: req.user?.id };
  if (status >= 500) logger.error({ ...log, err }, 'request failed');
  else logger.warn({ ...log, pgCode: err?.code, constraint: err?.constraint }, 'request rejected');
  res.status(status).json({ error: { code, message, ...(details ? { details } : {}), requestId: req.id } });
};
