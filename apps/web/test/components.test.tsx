import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const login = vi.fn(); const register = vi.fn(); const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: push }), useSearchParams: () => new URLSearchParams('next=/orders'), usePathname: () => '/' }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ login, register, user: null, ready: true }), homeFor: () => '/' }));
const sse = vi.fn(); const apiFn = vi.fn();
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<any>()), streamSSE: (...a: any[]) => sse(...a), api: (...a: any[]) => apiFn(...a) }));

import { LoginForm, RegisterForm } from '@/components/store/AuthForms';
import { Button, EmptyState, ErrorState, StatusBadge } from '@/components/ui';
import { ProductCard } from '@/components/store/ProductCard';
import { OrderTimeline } from '@/components/store/OrderTimeline';
import { AssistantPanel } from '@/components/store/Assistant';
import { Donut } from '@/components/charts';
import { ApiError } from '@/lib/api';

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
beforeEach(() => { vi.clearAllMocks(); });

describe('auth forms (React Hook Form + shared Zod schemas)', () => {
  it('shows field errors and does not submit invalid input', async () => {
    wrap(<LoginForm />);
    await userEvent.type(screen.getByLabelText('Email'), 'not-an-email');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/invalid email/i)).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });
  it('submits valid credentials and follows a safe ?next redirect', async () => {
    login.mockResolvedValue({ role: 'CUSTOMER' });
    wrap(<LoginForm />);
    await userEvent.type(screen.getByLabelText('Email'), 'customer@marketsphere.test');
    await userEvent.type(screen.getByLabelText('Password'), 'Marketsphere#2026');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(login).toHaveBeenCalledWith('customer@marketsphere.test', 'Marketsphere#2026'));
    expect(push).toHaveBeenCalledWith('/orders');
  });
  it('surfaces API errors safely (e.g. account locked)', async () => {
    login.mockRejectedValue(new ApiError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.'));
    wrap(<LoginForm />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co'); await userEvent.type(screen.getByLabelText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many failed attempts');
  });
  it('demo workspace chips fill the form', async () => {
    wrap(<LoginForm />);
    await userEvent.click(screen.getByRole('button', { name: 'Seller' }));
    expect(screen.getByLabelText('Email')).toHaveValue('seller@marketsphere.test');
  });
  it('registration enforces the password policy from the shared schema', async () => {
    wrap(<RegisterForm />);
    await userEvent.type(screen.getByLabelText('Full name'), 'Pooja');
    await userEvent.type(screen.getByLabelText('Email'), 'p@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText(/at least 10 characters/i)).toBeInTheDocument();
    expect(register).not.toHaveBeenCalled();
  });
});

describe('UI primitives', () => {
  it('button shows a busy state and is disabled while loading', () => {
    render(<Button loading>Pay</Button>);
    const b = screen.getByRole('button', { name: 'Pay' });
    expect(b).toBeDisabled(); expect(b).toHaveAttribute('aria-busy', 'true');
  });
  it('status badges humanise enum values', () => { render(<StatusBadge status="PARTIALLY_SHIPPED" />); expect(screen.getByText('Partially shipped')).toBeInTheDocument(); });
  it('error state shows the request id for support and offers retry', async () => {
    const retry = vi.fn();
    render(<ErrorState error={new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong', undefined, 'req-123')} retry={retry} />);
    expect(screen.getByText('Reference: req-123')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' })); expect(retry).toHaveBeenCalled();
  });
  it('empty state renders title, body and action', () => { render(<EmptyState title="Nothing yet" body="Add something" action={<button>Go</button>} />); expect(screen.getByRole('heading', { name: 'Nothing yet' })).toBeInTheDocument(); });
  it('donut chart shows an empty state instead of an empty ring', () => { render(<Donut data={[{ s: 'a', n: 0 }]} nameKey="s" valueKey="n" label="Returns" />); expect(screen.getByText('Nothing to show yet')).toBeInTheDocument(); });
});

describe('storefront components', () => {
  it('product card shows sale, scarcity and sold-out states', () => {
    const { rerender } = render(<ProductCard p={{ id: '1', title: 'Watch', price_minor: 34900, compare_at_minor: 40900, available: 2 }} />);
    expect(screen.getByText(/Save 15%/)).toBeInTheDocument(); expect(screen.getByText('Only 2 left')).toBeInTheDocument();
    rerender(<ProductCard p={{ id: '1', title: 'Watch', price_minor: 34900, available: 0 }} />);
    expect(screen.getByText('Sold out')).toBeInTheDocument();
  });
  it('order timeline marks the current step and handles cancelled orders', () => {
    const { rerender } = render(<OrderTimeline status="SHIPPED" history={[{ to_status: 'PAID', created_at: '2026-12-01T10:00:00Z' }]} />);
    const steps = within(screen.getByRole('list', { name: 'Order progress' })).getAllByRole('listitem');
    expect(steps[3]).toHaveAttribute('aria-current', 'step');
    rerender(<OrderTimeline status="CANCELLED" history={[]} />);
    expect(screen.getByText(/cancelled/)).toBeInTheDocument();
  });
});

describe('AI assistant panel', () => {
  it('streams tokens progressively, shows cited sources and the AI label', async () => {
    sse.mockImplementation(async function* () {
      yield { event: 'meta', data: { conversationId: 'c1' } };
      yield { event: 'token', data: { text: 'Returns are accepted ' } };
      yield { event: 'token', data: { text: 'within 30 days [1]' } };
      yield { event: 'sources', data: [{ n: 1, type: 'POLICY', title: 'Returns & Refunds Policy', excerpt: 'Most items can be returned within 30 days', verified: false }] };
      yield { event: 'done', data: { messageId: 'm1', grounded: true, fallback: false } };
    });
    wrap(<AssistantPanel />);
    await userEvent.type(screen.getByLabelText('Message the assistant'), 'How long do I have to return?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/within 30 days \[1\]/)).toBeInTheDocument();
    expect(screen.getByText('1 source used')).toBeInTheDocument();
    expect(screen.getByText('AI-generated · cited')).toBeInTheDocument();
  });
  it('keeps the UI usable when the provider is unavailable', async () => {
    sse.mockImplementation(async function* () { throw new ApiError(503, 'AI_UNAVAILABLE', 'The AI assistant is temporarily unavailable. All store features keep working normally.'); });
    wrap(<AssistantPanel />);
    await userEvent.click(screen.getByRole('button', { name: 'When is shipping free?' }));
    expect(await screen.findByText(/All store features keep working/)).toBeInTheDocument();
    expect(screen.getByLabelText('Message the assistant')).toBeEnabled();
  });
  it('can cancel an in-flight answer', async () => {
    sse.mockImplementation(async function* (_p: string, _b: unknown, signal: AbortSignal) {
      yield { event: 'token', data: { text: 'Thinking' } };
      await new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    });
    wrap(<AssistantPanel />);
    await userEvent.click(screen.getByRole('button', { name: 'When is shipping free?' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Stopped.')).toBeInTheDocument();
  });
});
