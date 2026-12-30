import { z } from 'zod';

// Zod 4's default ("Too small: expected string to have >=2 characters") is shown to shoppers in forms.
z.config({
  customError: (issue) => {
    if (issue.origin !== 'string') return undefined;
    if (issue.code === 'too_small') return `String must contain at least ${issue.minimum} character(s)`;
    if (issue.code === 'too_big') return `String must contain at most ${issue.maximum} character(s)`;
    return undefined;
  }
});

const password = z.string().min(10, 'Password must be at least 10 characters').max(128)
  .regex(/[A-Za-z]/, 'Password needs a letter').regex(/[0-9]/, 'Password needs a number');

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password,
  fullName: z.string().trim().min(2).max(120)
});
export const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(128) });
export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(512) });
export const forgotPasswordSchema = z.object({ email: z.string().trim().toLowerCase().email() });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(256), password });

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20)
});

export const productQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  sellerId: z.string().uuid().optional(),
  inStock: z.enum(['true', 'false']).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc', 'rating']).default('newest')
});

const sku = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,40}$/, 'SKU: 3-40 chars, A-Z 0-9 -');
export const variantInputSchema = z.object({
  sku,
  name: z.string().trim().min(1).max(120),
  priceMinor: z.number().int().positive().max(100_000_000),
  compareAtMinor: z.number().int().positive().optional(),
  attributes: z.record(z.string().max(40), z.string().max(80)).default({})
});
export const productCreateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(5000).default(''),
  categorySlug: z.string().trim().min(2).max(80),
  brand: z.string().trim().max(80).optional(),
  imageUrl: z.string().url().max(500).optional(),
  variants: z.array(variantInputSchema).min(1).max(50)
});
export const productUpdateSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  description: z.string().trim().max(5000).optional(),
  brand: z.string().trim().max(80).optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']).optional()
});

export const cartItemSchema = z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(20) });
export const cartQtySchema = z.object({ quantity: z.number().int().min(0).max(20) });

export const addressSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  postalCode: z.string().trim().regex(/^[A-Za-z0-9 -]{3,12}$/),
  country: z.string().trim().length(2).toUpperCase()
});
export const checkoutSchema = z.object({ shippingAddress: addressSchema, couponCode: z.string().trim().toUpperCase().max(40).optional() });

export const stockAdjustSchema = z.object({
  variantId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  delta: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0, 'delta cannot be 0'),
  reason: z.enum(['RECEIPT', 'ADJUSTMENT', 'DAMAGE', 'CYCLE_COUNT']),
  reference: z.string().trim().max(120).optional()
});

export const returnRequestSchema = z.object({
  orderId: z.string().uuid(),
  items: z.array(z.object({ orderItemId: z.string().uuid(), quantity: z.number().int().min(1) })).min(1),
  reason: z.string().trim().min(5).max(1000)
});
export const reviewSchema = z.object({
  productId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().max(3000).default('')
});
export const sellerApplicationSchema = z.object({
  businessName: z.string().trim().min(2).max(160),
  taxId: z.string().trim().regex(/^[A-Z0-9-]{5,30}$/i, 'Tax ID format invalid'),
  contactPhone: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/),
  description: z.string().trim().max(2000).default('')
});
export const couponSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/),
  type: z.enum(['PERCENT', 'FIXED']),
  value: z.number().int().positive(),
  minSubtotalMinor: z.number().int().min(0).default(0),
  maxRedemptions: z.number().int().positive().optional(),
  perUserLimit: z.number().int().positive().default(1),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional()
}).refine((c) => c.type !== 'PERCENT' || c.value <= 90, { message: 'Percent discount capped at 90', path: ['value'] });

export const assistantMessageSchema = z.object({
  conversationId: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(2000)
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ProductCreateInput = z.infer<typeof productCreateSchema>;
export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type AddressInput = z.infer<typeof addressSchema>;
export type ReturnRequestInput = z.infer<typeof returnRequestSchema>;
export type ReviewInput = z.infer<typeof reviewSchema>;
export type SellerApplicationInput = z.infer<typeof sellerApplicationSchema>;
