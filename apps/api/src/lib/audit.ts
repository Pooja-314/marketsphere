import type { Request } from 'express';
import { query, type Db } from './db.js';

export async function audit(db: Db, req: Request | null, action: string, entityType: string, entityId: string | null, metadata: Record<string, unknown> = {}) {
  await query(
    `INSERT INTO audit_logs(actor_id, actor_role, action, entity_type, entity_id, request_id, ip, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [req?.user?.id ?? null, req?.user?.role ?? 'SYSTEM', action, entityType, entityId, req?.id ?? null, req?.ip ?? null, metadata],
    db
  );
}
