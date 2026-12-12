'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { OrdersTable } from '@/components/dashboard/OrdersTable';
export default function Page() { return <DashboardShell role="ADMIN" title="Order monitoring" subtitle="All marketplace orders"><OrdersTable /></DashboardShell>; }
