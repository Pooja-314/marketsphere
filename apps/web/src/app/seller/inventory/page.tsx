'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { InventoryTable } from '@/components/dashboard/InventoryTable';
export default function Page() { return <DashboardShell role="SELLER" title="Inventory" subtitle="Your SKUs across fulfilment centres"><InventoryTable /></DashboardShell>; }
