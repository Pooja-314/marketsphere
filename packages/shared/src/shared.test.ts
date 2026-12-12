import { describe, it, expect } from 'vitest';
import { can, canTransition, applyBps, couponSchema, registerSchema } from './index.js';
describe('shared contracts', () => {
  it('RBAC denies customers admin permissions', () => {
    expect(can('CUSTOMER', 'user:manage')).toBe(false);
    expect(can('ADMIN', 'user:manage')).toBe(true);
  });
  it('order state machine rejects illegal transitions', () => {
    expect(canTransition('PENDING_PAYMENT', 'PAID')).toBe(true);
    expect(canTransition('CANCELLED', 'PAID')).toBe(false);
    expect(canTransition('SHIPPED', 'PENDING_PAYMENT')).toBe(false);
  });
  it('bps rounding is integer', () => { expect(applyBps(999, 1000)).toBe(100); });
  it('coupon percent capped', () => {
    expect(couponSchema.safeParse({ code: 'BIG95', type: 'PERCENT', value: 95 }).success).toBe(false);
  });
  it('weak passwords rejected', () => {
    expect(registerSchema.safeParse({ email: 'a@b.co', password: 'short', fullName: 'Al' }).success).toBe(false);
  });
});
