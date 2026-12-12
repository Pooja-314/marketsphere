'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { InventoryTable } from '@/components/dashboard/InventoryTable';
export default function Page() { return <DashboardShell role={['WAREHOUSE', 'ADMIN']} title="Inventory" subtitle="All SKUs across fulfilment centres"><InventoryTable /></DashboardShell>; }
