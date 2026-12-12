import { AuthLayout } from '@/components/layout/AuthLayout';
import { RegisterForm } from '@/components/store/AuthForms';
export const metadata = { title: 'Create account' };
export default function Page() { return <AuthLayout title="Create your account" subtitle="Shop independent makers with protected checkout."><RegisterForm /></AuthLayout>; }
