import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { api, deliveredOrder, makeProduct, makeUser, paidOrder, sendPaymentWebhook } from './helpers.js';
import { query } from '../src/lib/db.js';
import { paymentProvider } from '../src/adapters/payment.js';
import { issueRefund } from '../src/services/refunds.js';

type User = Awaited<ReturnType<typeof makeUser>>;
let seller: User, customer: User, support: User, support2: User, admin: User;
let provider: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  [seller, customer, support, support2, admin] = [await makeUser('SELLER'), await makeUser('CUSTOMER'), await makeUser('SUPPORT'), await makeUser('SUPPORT'), await makeUser('ADMIN')];
});
beforeEach(() => { provider = vi.spyOn(paymentProvider, 'refund'); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const post = (u: User, path: string, body?: object, key?: string) => {
  const r = api().post(`/api/v1${path}`).set(u.auth); if (key) r.set('Idempotency-Key', key);
  return body ? r.send(body) : r;
};
const goodwill = (u: User, orderId: string, amountMinor: number, key: string = randomUUID()) => post(u, '/refunds', { orderId, amountMinor, reason: 'Late delivery apology' }, key);
const decide = (u: User, id: string, decision = 'APPROVE') => post(u, `/refunds/${id}/decision`, { decision });
const rows = async (orderId: string) => (await query(`SELECT * FROM refunds WHERE order_id = $1 ORDER BY idempotency_key`, [orderId])).rows;
const money = async (orderId: string) => (await query(`SELECT o.refunded_minor AS order_refunded, p.refunded_minor AS reserved, o.status FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.id = $1`, [orderId])).rows[0];
const returnStatus = async (id: string) => (await query(`SELECT status FROM returns WHERE id = $1`, [id])).rows[0].status;
const events = async (refundId: string) => (await query(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at, id`, [refundId])).rows.map((r) => r.action);

async function approvedReturn(price: number) {
  const p = await makeProduct(seller, 5, price);
  const { order } = await deliveredOrder(customer, p.variantId);
  const r = await post(customer, '/returns', { orderId: order.id, items: [{ orderItemId: order.items[0].id, quantity: 1 }], reason: 'Arrived scratched' });
  await api().patch(`/api/v1/returns/${r.body.data.id}`).set(support.auth).send({ action: 'approve' });
  return { orderId: order.id, returnId: r.body.data.id as string, path: `/returns/${r.body.data.id}/refund` };
}
/** Order whose captured amount is exactly `paid`, so percentage boundaries are exact. */
async function orderPaying(paid: number) {
  const p = await makeProduct(seller, 5, 1000);
  const { id } = await paidOrder(customer, p.variantId);
  await query(`UPDATE orders SET subtotal_minor = $2, discount_minor = 0, shipping_minor = 0, tax_minor = 0, total_minor = $2 WHERE id = $1`, [id, paid]);
  await query(`UPDATE payments SET amount_minor = $2 WHERE order_id = $1`, [id, paid]);
  return id;
}

describe('refund outcomes', () => {
  it('REGRESSION: a declined refund is never replayed as success, and the return stays unrefunded', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.failNextRefund = true;
    const first = await post(support, r.path);
    expect([first.status, first.body.error.code]).toEqual([502, 'REFUND_PROVIDER_FAILED']);
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    expect(await money(r.orderId)).toEqual({ order_refunded: 0, reserved: 0, status: 'RETURN_REQUESTED' });

    paymentProvider.failNextRefund = true; // still declined on the second attempt
    expect((await post(support, r.path)).status).toBe(502);
    expect(await returnStatus(r.returnId)).toBe('APPROVED');

    const third = await post(support, r.path);
    expect([third.status, third.body.data.status]).toEqual([201, 'SUCCEEDED']);
    expect(await returnStatus(r.returnId)).toBe('REFUNDED');
    const all = await rows(r.orderId);
    expect(all.map((x) => x.status)).toEqual(['FAILED', 'FAILED', 'SUCCEEDED']);
    expect(new Set(all.map((x) => x.provider_refund_id)).size).toBe(3); // every provider reference is kept
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 3000, reserved: 3000 });
  });

  it('a repeated successful refund returns the same refund and never calls the provider again', async () => {
    const r = await approvedReturn(3000);
    const a = await post(support, r.path); const calls = provider.mock.calls.length;
    const b = await post(support2, r.path);
    expect([a.status, b.status, b.body.data.id]).toEqual([201, 200, a.body.data.id]);
    expect(provider.mock.calls.length).toBe(calls);
  });

  it('concurrent retries after a decline make one new attempt', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.failNextRefund = true;
    await post(support, r.path);
    provider.mockClear();
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => post(i % 2 ? support : support2, r.path)));
    expect(res.every((x) => [200, 201].includes(x.status))).toBe(true);
    expect((await rows(r.orderId)).map((x) => x.status)).toEqual(['FAILED', 'SUCCEEDED']);
    expect(new Set(provider.mock.calls.map((x: any) => x[0].idempotencyKey)).size).toBe(1); // one provider key = one payout
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 3000, reserved: 3000 });
  });

  it('a provider timeout is UNKNOWN: nothing is marked refunded, the amount stays reserved, and rechecking reuses the key', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.nextRefund = 'TIMEOUT';
    const t = await post(support, r.path);
    expect([t.status, t.body.error.code]).toEqual([502, 'REFUND_OUTCOME_UNKNOWN']);
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 0, reserved: 3000 });
    const [u] = await rows(r.orderId);
    expect(u).toMatchObject({ status: 'UNKNOWN', provider_refund_id: null, completed_at: null, provider_response: { status: 'NO_CONFIRMATION' } });
    expect((await goodwill(support, r.orderId, 100)).body.error.code).toBe('REFUND_OUTCOME_UNKNOWN'); // no second payout meanwhile
    expect((await api().get('/api/v1/refunds').set(support.auth)).body.data.map((x: any) => x.id)).toContain(u.id);

    const done = await post(support, `/refunds/${u.id}/recheck`);
    expect([done.status, done.body.data.status]).toEqual([200, 'SUCCEEDED']);
    expect(await returnStatus(r.returnId)).toBe('REFUNDED');
    expect(new Set(provider.mock.calls.map((x: any) => x[0].idempotencyKey))).toEqual(new Set([u.idempotency_key]));
    expect(await rows(r.orderId)).toHaveLength(1);
    expect((await post(support, `/refunds/${u.id}/recheck`)).body.error.code).toBe('REFUND_NOT_UNSETTLED');
  });

  it('a provider that never answers is cut off and recorded as UNKNOWN', async () => {
    const id = await orderPaying(10_000);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    provider.mockImplementation(() => { setImmediate(() => vi.advanceTimersByTime(7_000)); return new Promise(() => undefined); });
    await expect(issueRefund({ orderId: id, amountMinor: 100, reason: 'hangs', actorId: support.id, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'REFUND_OUTCOME_UNKNOWN' });
    expect((await rows(id))[0].status).toBe('UNKNOWN');
  });

  it('a PENDING provider answer is reported as not refunded, then settled once by the signed webhook', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.nextRefund = 'PENDING';
    const p = await post(support, r.path);
    expect([p.status, p.body.data.status]).toEqual([202, 'PENDING']);
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    const pay = (await query(`SELECT provider_payment_id FROM payments WHERE order_id = $1`, [r.orderId])).rows[0];
    const data = { paymentId: pay.provider_payment_id, amountMinor: 3000, currency: 'USD', refundId: p.body.data.provider_refund_id };
    const send = async (d: typeof data) => { const e = paymentProvider.buildEvent('refund.succeeded', d); return (await sendPaymentWebhook(e.raw, e.signature)).body.data.action; };
    expect(await send({ ...data, amountMinor: 2999 })).toBe('ignored'); // wrong amount confirms nothing
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    expect(await send(data)).toBe('refund_confirmed');
    expect(await send(data)).toBe('refund_confirmed'); // re-emitted under a new event id
    expect(await returnStatus(r.returnId)).toBe('REFUNDED');
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 3000, reserved: 3000 });
  });

  it('an order that ships during the provider call keeps the refund on record; one already shipped is refused before any money moves', async () => {
    const id = await orderPaying(10_000);
    provider.mockImplementationOnce(async (i: any) => { await query(`UPDATE orders SET status = 'SHIPPED' WHERE id = $1`, [id]); return { providerRefundId: `re_${i.idempotencyKey}`, status: 'SUCCEEDED' }; });
    expect((await goodwill(support, id, 100)).status).toBe(201);
    expect(await money(id)).toEqual({ order_refunded: 100, reserved: 100, status: 'SHIPPED' });
    provider.mockClear();
    expect((await goodwill(support, id, 100)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    expect(provider).not.toHaveBeenCalled();
  });

  it('a return wrongly marked REFUNDED by the old defect is reported, not presented as paid', async () => {
    const r = await approvedReturn(3000);
    await expect(query(`UPDATE returns SET status = 'REFUNDED' WHERE id = $1`, [r.returnId])).rejects.toMatchObject({ constraint: 'returns_refunded_needs_refund' });
    const old = (await query(`INSERT INTO returns(order_id, customer_id, reason, status) VALUES ($1,$2,'from before migration 006','REFUNDED') RETURNING id`, [r.orderId, customer.id])).rows[0].id;
    expect((await post(support, `/returns/${old}/refund`)).body.error.code).toBe('REFUND_RECORD_MISSING');
  });

  it('a refund the provider already accepted is looked up, never sent again, and can still end as declined', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.nextRefund = 'PENDING';
    const id = (await post(support, r.path)).body.data.id;
    provider.mockClear();
    const lookup = vi.spyOn(paymentProvider, 'getRefund').mockImplementationOnce(async (ref) => ({ providerRefundId: ref, status: 'PENDING' }))
      .mockImplementationOnce(async (ref) => ({ providerRefundId: ref, status: 'FAILED', failureReason: 'bank_rejected' }));
    expect((await post(support, `/refunds/${id}/recheck`)).status).toBe(202);
    expect((await post(support, `/refunds/${id}/recheck`)).body.error.code).toBe('REFUND_PROVIDER_FAILED');
    expect([lookup.mock.calls.length, provider.mock.calls.length]).toEqual([2, 0]);
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 0, reserved: 0 });
  });

  it('an unknown refund is never sent again once the provider may have forgotten its key', async () => {
    const r = await approvedReturn(3000);
    paymentProvider.nextRefund = 'TIMEOUT';
    await post(support, r.path);
    const [u] = await rows(r.orderId);
    await query(`UPDATE refunds SET created_at = now() - interval '25 hours' WHERE id = $1`, [u.id]);
    provider.mockClear();
    for (const path of [`/refunds/${u.id}/recheck`, r.path]) expect((await post(support, path)).body.error.code).toBe('REFUND_NEEDS_MANUAL_REVIEW');
    expect(provider).not.toHaveBeenCalled();
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 0, reserved: 3000 }); // still held, so it cannot be refunded another way
  });

  it('a goodwill request repeated after a lost reply returns the first refund and says so', async () => {
    const id = await orderPaying(10_000); const key = randomUUID();
    const a = await goodwill(support, id, 100, key), b = await goodwill(support, id, 100, key);
    expect([a.status, a.body.meta.replayed, b.status, b.body.meta.replayed, b.body.data.id]).toEqual([201, false, 200, true, a.body.data.id]);
  });

  it('refuses the same idempotency key for a different amount', async () => {
    const id = await orderPaying(10_000); const key = randomUUID();
    expect((await goodwill(support, id, 100, key)).status).toBe(201);
    expect((await goodwill(support, id, 200, key)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('second approver above 500 USD', () => {
  it('REGRESSION: a return refund above 500 USD waits for a different authorised person, and records both', async () => {
    const r = await approvedReturn(60_000);
    const req = await post(support, r.path);
    expect([req.status, req.body.data.status]).toEqual([202, 'AWAITING_APPROVAL']);
    const id = req.body.data.id;
    expect(provider).not.toHaveBeenCalled();
    expect((await post(support, r.path)).body.data).toMatchObject({ id, status: 'AWAITING_APPROVAL' }); // asking again changes nothing
    expect((await post(support2, r.path)).body.data).toMatchObject({ id, status: 'AWAITING_APPROVAL' }); // approval must be explicit
    expect((await post(support, `/refunds/${id}/recheck`)).status).toBe(409); // recheck is not a way round
    expect((await decide(support, id)).body.error.code).toBe('FOUR_EYES_REQUIRED');
    for (const u of [customer, seller, await makeUser('WAREHOUSE')]) expect((await decide(u, id)).status).toBe(403);
    expect((await api().post(`/api/v1/refunds/${id}/decision`).send({ decision: 'APPROVE' })).status).toBe(401);
    expect(provider).not.toHaveBeenCalled();
    expect(await returnStatus(r.returnId)).toBe('APPROVED');

    const done = await decide(support2, id);
    expect([done.status, done.body.data.status]).toEqual([200, 'SUCCEEDED']);
    const [row] = await rows(r.orderId);
    expect(row).toMatchObject({ created_by: support.id, approved_by: support2.id, amount_minor: 60_000, currency: 'USD', status: 'SUCCEEDED', provider_response: { status: 'SUCCEEDED' } });
    expect(row.reason).toContain('Arrived scratched');
    expect([row.created_at, row.approved_at, row.completed_at, row.provider_refund_id].every(Boolean)).toBe(true);
    expect(await events(id)).toEqual(['refund.requested', 'refund.approved', 'refund.succeeded']);
    expect(await returnStatus(r.returnId)).toBe('REFUNDED');
  });

  it('exactly 500.00 needs one person; 500.01 needs two', async () => {
    const at = await approvedReturn(50_000), above = await approvedReturn(50_001);
    expect((await post(support, at.path)).body.data.status).toBe('SUCCEEDED');
    expect((await post(support, above.path)).body.data.status).toBe('AWAITING_APPROVAL');
  });

  it('applies to goodwill and to admins, and cannot be avoided by splitting', async () => {
    const id = await orderPaying(1_000_000);
    expect((await goodwill(admin, id, 60_000)).body.data.status).toBe('AWAITING_APPROVAL');
    expect((await goodwill(support, id, 30_000)).body.data.status).toBe('SUCCEEDED');
    expect((await goodwill(support, id, 20_000)).body.data.status).toBe('SUCCEEDED');
    expect((await goodwill(support2, id, 1)).body.data.status).toBe('AWAITING_APPROVAL');
  });

  it('split requests sent at the same moment cannot slip past the limit', async () => {
    const id = await orderPaying(1_000_000);
    const res = await Promise.all([1, 2, 3, 4].map(() => goodwill(support, id, 30_000)));
    expect(res.map((x) => x.body.data.status).sort()).toEqual(['AWAITING_APPROVAL', 'AWAITING_APPROVAL', 'AWAITING_APPROVAL', 'SUCCEEDED']);
  });

  it.each([['suspended', `status = 'SUSPENDED'`], ['moved to another role', `role = 'WAREHOUSE'`]])('staff %s lose refund rights at once, even with a valid token', async (_n, change) => {
    const r = await approvedReturn(60_000); const leaver = await makeUser('SUPPORT');
    const id = (await post(support, r.path)).body.data.id;
    await query(`UPDATE users SET ${change} WHERE id = $1`, [leaver.id]);
    expect((await decide(leaver, id)).status).toBe(403);
    expect((await goodwill(leaver, await orderPaying(10_000), 100)).status).toBe(403);
    expect(provider).not.toHaveBeenCalled();
  });

  it('simultaneous approvals pay once; a decision cannot be changed afterwards', async () => {
    const r = await approvedReturn(60_000);
    const id = (await post(support, r.path)).body.data.id;
    const res = await Promise.all([support2, admin, support, support2, admin, support].map((u) => decide(u, id)));
    expect(res[2].status).not.toBe(200); expect(res[5].status).not.toBe(200);
    expect(res.some((x) => x.status === 200)).toBe(true);
    expect(await rows(r.orderId)).toHaveLength(1);
    expect(new Set(provider.mock.calls.map((x: any) => x[0].idempotencyKey)).size).toBe(1);
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 60_000, reserved: 60_000 });
    expect((await decide(admin, id, 'REJECT')).body.error.code).toBe('REFUND_ALREADY_DECIDED');
  });

  it('declining releases the reserved amount and moves no money; asking again needs a fresh approval', async () => {
    const r = await approvedReturn(60_000);
    const id = (await post(support, r.path)).body.data.id;
    expect((await money(r.orderId)).reserved).toBe(60_000);
    expect((await decide(support2, id, 'REJECT')).body.data.status).toBe('REJECTED');
    expect(await money(r.orderId)).toMatchObject({ order_refunded: 0, reserved: 0 });
    expect(provider).not.toHaveBeenCalled();
    const again = await post(support, r.path);
    expect(again.body.data.status).toBe('AWAITING_APPROVAL'); expect(again.body.data.id).not.toBe(id);
  });

  it('a retry after an approved refund is declined by the provider needs a fresh approval', async () => {
    const r = await approvedReturn(60_000);
    const id = (await post(support, r.path)).body.data.id;
    paymentProvider.failNextRefund = true;
    expect((await decide(support2, id)).body.error.code).toBe('REFUND_PROVIDER_FAILED');
    expect(await returnStatus(r.returnId)).toBe('APPROVED');
    expect((await post(support, r.path)).body.data.status).toBe('AWAITING_APPROVAL');
  });

  it('the database itself refuses an unapproved or self-approved refund above 500 USD', async () => {
    const id = await orderPaying(1_000_000);
    const pay = (await query(`SELECT id FROM payments WHERE order_id = $1`, [id])).rows[0].id;
    const insert = (amount: number, approver: string | null) => query(`INSERT INTO refunds(order_id, payment_id, amount_minor, status, idempotency_key, reason, created_by, approved_by) VALUES ($1,$2,$3,'PENDING',$4,'x',$5,$6)`, [id, pay, amount, randomUUID(), support.id, approver]);
    await expect(insert(50_001, null)).rejects.toMatchObject({ constraint: 'refunds_second_approver_check' });
    await expect(insert(50_001, support.id)).rejects.toMatchObject({ constraint: 'refunds_distinct_approver_check' });
  });

  it('currencies other than USD always need a second approver', async () => {
    const id = await orderPaying(10_000);
    await query(`UPDATE payments SET currency = 'EUR' WHERE order_id = $1`, [id]);
    expect((await goodwill(support, id, 100)).body.data).toMatchObject({ status: 'AWAITING_APPROVAL', currency: 'EUR' });
  });

  it('system refunds for closed orders are not blocked by the staff rules', async () => {
    const id = await orderPaying(90_000);
    const out = await issueRefund({ orderId: id, amountMinor: null, reason: 'Payment received after order closed', actorId: null, idempotencyKey: `auto_refund:${id}` });
    expect(out.refund).toMatchObject({ status: 'SUCCEEDED', amount_minor: 90_000 });
  });
});

describe('AI-assisted refunds', () => {
  async function agentApproval(returnId: string, requester: User, decider: User, status = 'APPROVED') {
    const run = (await query(`INSERT INTO agent_executions(user_id, user_role, workflow, goal, state, prompt_version, correlation_id) VALUES ($1,'SUPPORT','return_resolution','refund','EXECUTING','test','test') RETURNING id`, [requester.id])).rows[0].id;
    const key = `agent:${run}:issue_return_refund`;
    await query(`INSERT INTO human_approvals(execution_id, action, proposed_args, rationale, status, requested_by, decided_by, decided_at, idempotency_key, risk_level)
      VALUES ($1,'issue_return_refund',$2,'r',$3,$4,$5,now(),$6,'FINANCIAL')`, [run, { returnId }, status, requester.id, decider.id, key]);
    return key;
  }

  it('a recorded approval by a different person completes the refund and records both people', async () => {
    const r = await approvedReturn(60_000);
    const key = await agentApproval(r.returnId, support, support2);
    expect((await post(support2, r.path, undefined, key)).body.data).toMatchObject({ status: 'SUCCEEDED', created_by: support.id, approved_by: support2.id });
  });

  it.each<[string, (returnId: string) => Promise<string>]>([
    ['invented', async () => `agent:${randomUUID()}:issue_return_refund`],
    ['for another return', async () => agentApproval(randomUUID(), support, support2)],
    ['decided by someone else', (id) => agentApproval(id, support, admin)],
    ['self-approved', (id) => agentApproval(id, support2, support2)],
    ['not decided yet', (id) => agentApproval(id, support, support2, 'PENDING')],
    ['requested by someone who may not refund', (id) => agentApproval(id, customer, support2)]
  ])('an approval that is %s does not count: the refund waits for a second approver', async (_name, approval) => {
    const r = await approvedReturn(60_000);
    expect((await post(support2, r.path, undefined, await approval(r.returnId))).body.data).toMatchObject({ status: 'AWAITING_APPROVAL', created_by: support2.id, approved_by: null });
    expect(provider).not.toHaveBeenCalled();
  });
});

describe('15% goodwill limit', () => {
  it.each([[14_999, 201], [15_000, 201], [15_001, 409]])('on 1000.00 paid, %i minor units gives %i', async (amount, status) => {
    const r = await goodwill(support, await orderPaying(100_000), amount);
    expect(r.status).toBe(status);
    if (status === 409) expect(r.body.error).toMatchObject({ code: 'GOODWILL_LIMIT_EXCEEDED', details: { limit: 15_000, alreadyUsed: 0 } });
  });

  it('never rounds the limit up: 15% of 0.99 is 14 minor units', async () => {
    const id = await orderPaying(99);
    expect((await goodwill(support, id, 15)).status).toBe(409);
    expect((await goodwill(support, id, 14)).status).toBe(201);
  });

  it('counts earlier goodwill, including requests still waiting, and frees it when one is declined', async () => {
    const id = await orderPaying(1_000_000); // limit 1500.00
    const big = (await goodwill(support, id, 140_000)).body.data;
    expect(big.status).toBe('AWAITING_APPROVAL');
    expect((await goodwill(support, id, 10_000)).status).toBe(201);
    expect((await goodwill(support2, id, 1)).body.error.code).toBe('GOODWILL_LIMIT_EXCEEDED'); // a second approver is no exception
    await decide(support2, big.id, 'REJECT');
    expect((await goodwill(support2, id, 1)).status).toBe(201);
  });

  it('is measured on the original amount paid, and return refunds do not use it up', async () => {
    const r = await approvedReturn(10_000);
    const paid = (await query(`SELECT amount_minor FROM payments WHERE order_id = $1`, [r.orderId])).rows[0].amount_minor;
    expect((await goodwill(support, r.orderId, Math.floor(paid * 15 / 100) + 1)).status).toBe(409);
    expect((await post(support, r.path)).status).toBe(201);
    const left = paid - 10_000; // after the return only shipping and tax are left
    expect((await goodwill(support, r.orderId, Math.min(left, Math.floor(paid * 15 / 100)))).status).toBe(201);
  });
});
