import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'SUPPORT' }, ready: true }) }));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({ children }: any) => <main>{children}</main> }));
const apiFn = vi.fn();
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<any>()), api: (...a: any[]) => apiFn(...a) }));
import Page from '@/app/support/returns/page';
import { ApiError } from '@/lib/api';

describe('goodwill form', () => {
  it('keeps the same key when a request is repeated after a lost connection or a page reload, and changes it with the reason', async () => {
    const keys: string[] = [];
    apiFn.mockImplementation(async (path: string, o?: any) => {
      if (path !== '/refunds') return { data: [] };
      keys.push(o.idempotencyKey); throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach MarketSphere right now.');
    });
    const open = async (reason: string) => {
      const v = render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
      await userEvent.type(screen.getByLabelText('Order ID'), 'a1'); await userEvent.type(screen.getByLabelText('Amount'), '5'); await userEvent.type(screen.getByLabelText('Reason'), reason);
      return v;
    };
    const send = async (n: number) => { await userEvent.click(screen.getByRole('button', { name: 'Refund' })); await waitFor(() => expect(keys).toHaveLength(n)); await waitFor(() => expect(screen.getByRole('button', { name: 'Refund' })).toBeEnabled()); };
    const first = await open('Late delivery'); await send(1); await send(2); first.unmount();
    const second = await open('Late delivery '); await send(3); second.unmount();
    await open('Damaged box'); await send(4);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(keys[0]).toMatch(/^[\w:-]{8,100}$/);
    expect(keys[3]).not.toBe(keys[0]);
  });
});
