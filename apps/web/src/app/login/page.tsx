import { Suspense } from 'react';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { LoginForm } from '@/components/store/AuthForms';
export const metadata = { title: 'Sign in' };
export default function Page() { return <AuthLayout title="Welcome back" subtitle="Sign in to your MarketSphere account."><Suspense><LoginForm /></Suspense></AuthLayout>; }
