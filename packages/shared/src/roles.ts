export const ROLES = ['CUSTOMER', 'SELLER', 'WAREHOUSE', 'SUPPORT', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

/** Permission catalogue. Roles map to permissions; resource ownership is checked separately. */
export const PERMISSIONS = {
  'catalog:read': ['CUSTOMER', 'SELLER', 'WAREHOUSE', 'SUPPORT', 'ADMIN'],
  'catalog:write': ['SELLER', 'ADMIN'],
  'catalog:moderate': ['ADMIN'],
  'cart:use': ['CUSTOMER'],
  'order:place': ['CUSTOMER'],
  'order:read:own': ['CUSTOMER'],
  'order:read:seller': ['SELLER'],
  'order:read:any': ['SUPPORT', 'ADMIN', 'WAREHOUSE'],
  'order:fulfil': ['WAREHOUSE', 'ADMIN'],
  'order:cancel:any': ['SUPPORT', 'ADMIN'],
  'inventory:read': ['SELLER', 'WAREHOUSE', 'ADMIN'],
  'inventory:adjust': ['WAREHOUSE', 'ADMIN', 'SELLER'],
  'return:request': ['CUSTOMER'],
  'return:review': ['SUPPORT', 'ADMIN'],
  'refund:issue': ['SUPPORT', 'ADMIN'],
  'review:write': ['CUSTOMER'],
  'review:moderate': ['ADMIN'],
  'seller:apply': ['CUSTOMER', 'SELLER'],
  'seller:approve': ['ADMIN'],
  'settlement:read:own': ['SELLER'],
  'settlement:run': ['ADMIN'],
  'coupon:manage': ['ADMIN', 'SELLER'],
  'user:manage': ['ADMIN'],
  'user:lookup': ['SUPPORT', 'ADMIN'],
  'dispute:manage': ['SUPPORT', 'ADMIN'],
  'audit:read': ['ADMIN'],
  'analytics:marketplace': ['ADMIN'],
  'analytics:seller': ['SELLER'],
  'ai:assistant': ['CUSTOMER', 'SELLER', 'WAREHOUSE', 'SUPPORT', 'ADMIN'],
  'ai:approve': ['SUPPORT', 'ADMIN'],
  'ai:admin': ['ADMIN']
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
