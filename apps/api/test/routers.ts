export { authRouter } from '../src/modules/auth.js';
import { catalogRouter } from '../src/modules/catalog.js';
import { sellersRouter } from '../src/modules/sellers.js';
import { cartRouter } from '../src/modules/cart.js';
import { ordersRouter } from '../src/modules/orders.js';
import { webhooksRouter } from '../src/modules/webhooks.js';
import { inventoryRouter } from '../src/modules/inventory.js';
import { returnsRouter } from '../src/modules/returns.js';
import { reviewsRouter } from '../src/modules/reviews.js';
import { couponsRouter } from '../src/modules/coupons.js';
import { settlementsRouter } from '../src/modules/settlements.js';
import { supportRouter } from '../src/modules/support.js';
import { adminRouter } from '../src/modules/admin.js';
import { analyticsRouter } from '../src/modules/analytics.js';
import { aiRouter } from '../src/modules/ai.js';
import { feedsRouter } from '../src/modules/feeds.js';
export const others = [catalogRouter, sellersRouter, cartRouter, ordersRouter, webhooksRouter, inventoryRouter, returnsRouter, reviewsRouter, couponsRouter,
  settlementsRouter, supportRouter, adminRouter, analyticsRouter, aiRouter, feedsRouter];
