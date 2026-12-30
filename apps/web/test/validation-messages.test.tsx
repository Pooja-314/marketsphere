import { addressSchema } from '@marketsphere/shared';
import { describe, expect, it } from 'vitest';

describe('form messages', () => {
  it('stay readable instead of showing library wording', () => {
    const issues = addressSchema.safeParse({ fullName: '', line1: 'x'.repeat(201) }).error!.issues;
    const message = (field: string) => issues.find((i) => i.path[0] === field)?.message;
    expect(message('fullName')).toBe('String must contain at least 2 character(s)');
    expect(message('line1')).toBe('String must contain at most 200 character(s)');
  });
});
