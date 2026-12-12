import { logger } from '../lib/logger.js';
export interface EmailProvider { readonly name: string; send(m: { to: string; subject: string; body: string; idempotencyKey: string }): Promise<{ messageId: string }> }

/** Development/test provider: writes a structured log line instead of sending. Recipient is masked. */
export class ConsoleEmailProvider implements EmailProvider {
  readonly name = 'console';
  async send(m: { to: string; subject: string; body: string; idempotencyKey: string }) {
    const masked = m.to.replace(/^(.).*(@.*)$/, '$1***$2');
    logger.info({ to: masked, subject: m.subject, idempotencyKey: m.idempotencyKey }, 'email (console provider)');
    return { messageId: `console-${m.idempotencyKey}` };
  }
}
export const emailProvider: EmailProvider = new ConsoleEmailProvider();
