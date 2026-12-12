'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { z } from 'zod';
import { loginSchema, registerSchema } from '@marketsphere/shared';
import { Button, Field, Input } from '@/components/ui';
import { useAuth, homeFor } from '@/lib/auth';
import { ApiError } from '@/lib/api';

const DEMOS = [['Customer', 'customer@marketsphere.test'], ['Seller', 'seller@marketsphere.test'], ['Warehouse', 'warehouse@marketsphere.test'], ['Support', 'support@marketsphere.test'], ['Admin', 'admin@marketsphere.test']];

export function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [error, setError] = useState<string | null>(null);
  const f = useForm<z.input<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const submit = f.handleSubmit(async (v) => {
    setError(null);
    try { const u = await login(v.email, v.password); router.push(next && next.startsWith('/') && !next.startsWith('//') ? next : homeFor(u.role)); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Sign in failed'); }
  });
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm font-medium text-danger">{error}</p>}
      <Field label="Email" htmlFor="email" error={f.formState.errors.email?.message}><Input id="email" type="email" autoComplete="email" invalid={!!f.formState.errors.email} {...f.register('email')} /></Field>
      <Field label="Password" htmlFor="password" error={f.formState.errors.password?.message}><Input id="password" type="password" autoComplete="current-password" invalid={!!f.formState.errors.password} {...f.register('password')} /></Field>
      <Button type="submit" loading={f.formState.isSubmitting} className="w-full" size="lg">Sign in</Button>
      <p className="text-center text-sm text-charcoal-400">New here? <Link href="/register" className="font-semibold text-emerald-800">Create an account</Link></p>
      <div className="rounded-xl bg-white p-3 shadow-soft">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-charcoal-400">Demo workspaces</p>
        <div className="flex flex-wrap gap-1.5">{DEMOS.map(([r, e]) => <button key={r} type="button" onClick={() => { f.setValue('email', e); f.setValue('password', 'Marketsphere#2026'); }} className="rounded-full bg-ivory px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50">{r}</button>)}</div>
      </div>
    </form>);
}

export function RegisterForm() {
  const { register: signup } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const f = useForm<z.input<typeof registerSchema>>({ resolver: zodResolver(registerSchema) });
  const submit = f.handleSubmit(async (v) => {
    setError(null);
    try { await signup(v.fullName, v.email, v.password); router.push('/'); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Registration failed'); }
  });
  const errs = f.formState.errors;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm font-medium text-danger">{error}</p>}
      <Field label="Full name" htmlFor="fullName" error={errs.fullName?.message}><Input id="fullName" autoComplete="name" invalid={!!errs.fullName} {...f.register('fullName')} /></Field>
      <Field label="Email" htmlFor="email" error={errs.email?.message}><Input id="email" type="email" autoComplete="email" invalid={!!errs.email} {...f.register('email')} /></Field>
      <Field label="Password" htmlFor="password" error={errs.password?.message} hint="At least 10 characters with a letter and a number"><Input id="password" type="password" autoComplete="new-password" invalid={!!errs.password} {...f.register('password')} /></Field>
      <Button type="submit" loading={f.formState.isSubmitting} className="w-full" size="lg">Create account</Button>
      <p className="text-center text-sm text-charcoal-400">Already have an account? <Link href="/login" className="font-semibold text-emerald-800">Sign in</Link></p>
    </form>);
}
