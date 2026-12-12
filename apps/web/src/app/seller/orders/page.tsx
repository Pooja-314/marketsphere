'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { OrdersTable } from '@/components/dashboard/OrdersTable';
export default function Page() { return <DashboardShell role="SELLER" title="Orders" subtitle="Orders containing your products (your lines only; customer details are private)"><OrdersTable /></DashboardShell>; }
