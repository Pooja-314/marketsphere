"""Generate apps/api/openapi/openapi.yaml and docs/api/MarketSphere.postman_collection.json from one route table.
Run: python infra/scripts/gen_api_docs.py   (CI checks the committed files are up to date via the route-coverage test)."""
import json, pathlib, re
ROOT = pathlib.Path(__file__).resolve().parents[2]

ERR = {"$ref": "#/components/schemas/Error"}
def err(desc, code, example_msg):
    return {"description": desc, "content": {"application/json": {"schema": ERR, "example": {"error": {"code": code, "message": example_msg, "requestId": "6f1c2b9e-1d1a-4a43-9a51-2a0d6c0f9c11"}}}}}
COMMON = {"401": err("Missing/invalid/revoked token", "UNAUTHORIZED", "Authentication required"),
          "403": err("Authenticated but role lacks permission", "FORBIDDEN", "You do not have permission to perform this action"),
          "422": err("Validation failed", "VALIDATION_FAILED", "Request validation failed"),
          "429": err("Rate limited (see Retry-After)", "RATE_LIMITED", "Too many requests, please slow down")}

# (method, path, tag, summary, auth/roles, body_schema|None, extra)
R = [
 ("post","/auth/register","Auth","Register a customer account","public","Register",{"201":"AuthResult","409":("EMAIL_TAKEN","An account with this email already exists")}),
 ("post","/auth/login","Auth","Log in (lockout after 5 failures / 15 min)","public","Login",{"200":"AuthResult","401":("UNAUTHORIZED","Invalid email or password"),"423":("ACCOUNT_LOCKED","Too many failed attempts. Try again later.")}),
 ("post","/auth/refresh","Auth","Rotate refresh token (reuse revokes the whole family)","public","Refresh",{"200":"TokenPair"}),
 ("post","/auth/logout","Auth","Revoke access token (+ refresh token / all devices)","any",None,{}),
 ("get","/auth/me","Auth","Current user","any",None,{"200":"User"}),
 ("post","/auth/forgot-password","Auth","Request password reset (always 202)","public","ForgotPassword",{"202":None}),
 ("post","/auth/reset-password","Auth","Reset password with single-use token","public","ResetPassword",{"400":("INVALID_RESET_TOKEN","Reset link is invalid or has expired")}),
 ("get","/categories","Catalog","List categories","public",None,{}),
 ("get","/products","Catalog","Search products (full-text, filters, sort, pagination)","public",None,{"query":["q","category","minPrice","maxPrice","sellerId","inStock","sort","page","pageSize"],"200":"ProductList"}),
 ("get","/products/{id}","Catalog","Product detail with variants, availability, images","public",None,{"200":"ProductDetail","404":("NOT_FOUND","Product not found")}),
 ("get","/products/{id}/reviews","Reviews","Published reviews for a product","public",None,{}),
 ("get","/seller/products","Seller catalog","List my products","SELLER",None,{}),
 ("post","/seller/products","Seller catalog","Create product with variants (SKUs)","SELLER","ProductCreate",{"201":"Product","409":("DUPLICATE","A record with these details already exists")}),
 ("patch","/seller/products/{id}","Seller catalog","Update own product (404 for other sellers' products)","SELLER","ProductUpdate",{}),
 ("delete","/seller/products/{id}","Seller catalog","Soft-delete own product","SELLER",None,{}),
 ("post","/seller/products/{id}/variants","Seller catalog","Add a variant/SKU","SELLER","VariantInput",{}),
 ("patch","/seller/variants/{id}","Seller catalog","Change price / activate variant","SELLER","VariantPatch",{}),
 ("post","/seller/feeds/import","Seller catalog","Bulk feed import (CSV/JSON) via Python feed engine; idempotent by file hash","SELLER","multipart",{"503":("FEED_SERVICE_UNAVAILABLE","The feed processing service is unavailable")}),
 ("get","/seller/feeds","Seller catalog","Feed import history","SELLER",None,{}),
 ("patch","/admin/products/{id}/moderation","Admin","Block/unblock a product","ADMIN","Moderation",{}),
 ("post","/seller-applications","Sellers","Apply to become a seller","CUSTOMER","SellerApplication",{"409":("APPLICATION_PENDING","You already have a pending application")}),
 ("get","/seller-applications/mine","Sellers","My applications","any",None,{}),
 ("post","/seller-applications/{id}/documents","Sellers","Upload verification document (PDF/PNG/JPEG, <=5MB, magic-byte checked)","any","multipart",{"413":("FILE_TOO_LARGE","File exceeds the 5 MB limit"),"422":("UNSUPPORTED_FILE_TYPE","Only PDF, PNG or JPEG files are accepted")}),
 ("get","/admin/seller-applications","Admin","Review queue","ADMIN",None,{}),
 ("post","/admin/seller-applications/{id}/decision","Admin","Approve/reject application","ADMIN","Decision",{"409":("ALREADY_DECIDED","Application already approved")}),
 ("get","/admin/sellers","Admin","Sellers with GMV","ADMIN",None,{}),
 ("patch","/admin/sellers/{id}","Admin","Suspend seller / change commission","ADMIN","SellerPatch",{}),
 ("get","/seller/me","Sellers","My seller profile","SELLER",None,{}),
 ("get","/cart","Cart","Get active cart","CUSTOMER",None,{"200":"Cart"}),
 ("post","/cart/items","Cart","Add item (max 20 per SKU)","CUSTOMER","CartItem",{"201":"Cart"}),
 ("patch","/cart/items/{variantId}","Cart","Set quantity (0 removes)","CUSTOMER","CartQty",{}),
 ("delete","/cart/items/{variantId}","Cart","Remove item","CUSTOMER",None,{}),
 ("post","/cart/quote","Cart","Price preview (no reservation)","CUSTOMER","Quote",{}),
 ("post","/orders","Checkout & orders","Checkout: price, reserve stock, create order + payment intent (atomic)","CUSTOMER","Checkout",{"idem":True,"201":"Order","200":"Order","409":("OUT_OF_STOCK","Sorry — AUR-CHRONO-LTD just sold out or has insufficient stock"),"422b":("COUPON_LIMIT_REACHED","You have already used this coupon")}),
 ("get","/orders","Checkout & orders","List orders (scoped by role)","any",None,{"query":["status","q","page","pageSize"]}),
 ("get","/orders/{id}","Checkout & orders","Order detail (owner / seller lines only / staff)","any",None,{"200":"Order","404":("NOT_FOUND","Order not found")}),
 ("post","/orders/{id}/pay","Payments","Get or create the payment intent","CUSTOMER",None,{}),
 ("post","/orders/{id}/cancel","Checkout & orders","Cancel an unpaid order (releases stock, voids coupon)","any",None,{"409":("NOT_CANCELLABLE","Only unpaid orders can be cancelled")}),
 ("get","/orders/{id}/return-eligibility","Returns & refunds","Deterministic return eligibility","any",None,{}),
 ("patch","/orders/{id}/status","Fulfilment","Mark PROCESSING","WAREHOUSE",None,{"409":("INVALID_STATE_TRANSITION","Order cannot move from PENDING_PAYMENT to PROCESSING")}),
 ("post","/orders/{id}/shipments","Fulfilment","Create (partial) shipment + label","WAREHOUSE","Shipment",{"idem":True,"422":("OVER_FULFILMENT","Shipment quantity exceeds what remains to be shipped")}),
 ("post","/payments/sandbox/confirm","Payments","SANDBOX: simulate card confirmation (signed webhook path)","CUSTOMER","SandboxConfirm",{}),
 ("post","/shipments/sandbox/{trackingNumber}/events","Fulfilment","SANDBOX: simulate carrier event","WAREHOUSE","SandboxShip",{}),
 ("post","/webhooks/payments/{provider}","Webhooks","Payment provider webhook (HMAC signed, deduplicated by event id)","signature","PaymentEvent",{"200":"WebhookResult","400":("INVALID_SIGNATURE","Webhook signature verification failed")}),
 ("post","/webhooks/shipping/{provider}","Webhooks","Carrier webhook (signed, deduplicated, out-of-order safe)","signature","ShippingEvent",{"400":("INVALID_SIGNATURE","Webhook signature verification failed")}),
 ("get","/warehouses","Inventory","List warehouses","SELLER|WAREHOUSE|ADMIN",None,{}),
 ("get","/inventory","Inventory","Stock by SKU and warehouse (sellers: own only)","SELLER|WAREHOUSE|ADMIN",None,{"query":["lowStock","q","warehouseId","page","pageSize"]}),
 ("post","/inventory/adjustments","Inventory","Receipt/damage/cycle count (idempotent)","SELLER|WAREHOUSE|ADMIN","StockAdjust",{"idem":True,"409":("INSUFFICIENT_STOCK","Adjustment would leave less stock than is currently reserved")}),
 ("get","/inventory/ledger","Inventory","Append-only stock movement ledger","SELLER|WAREHOUSE|ADMIN",None,{}),
 ("get","/inventory/reservations","Inventory","Reservations by status","SELLER|WAREHOUSE|ADMIN",None,{}),
 ("post","/returns","Returns & refunds","Request a return","CUSTOMER","ReturnRequest",{"422":("RETURN_NOT_ELIGIBLE","Order status is PAID; returns open after delivery")}),
 ("get","/returns","Returns & refunds","List returns (customer: own; staff: all)","any",None,{}),
 ("patch","/returns/{id}","Returns & refunds","Approve / reject / receive (restock)","SUPPORT|ADMIN","ReturnAction",{}),
 ("post","/returns/{id}/refund","Returns & refunds","Refund a return (exactly once; 202 = waiting for a second approver above 500 USD, or for the provider)","SUPPORT|ADMIN",None,{"201":"RefundResult","409":("RETURN_NOT_APPROVED","Return must be approved before refunding"),"502":("REFUND_PROVIDER_FAILED","The payment provider declined the refund; no money was moved")}),
 ("post","/refunds","Returns & refunds","Goodwill refund (idempotent; at most 15% of the amount paid per order; 202 = waiting for a second approver above 500 USD, or for the provider)","SUPPORT|ADMIN","Refund",{"idem":True,"201":"RefundResult","409":("GOODWILL_LIMIT_EXCEEDED","Goodwill refunds are limited to 15% of the amount paid for the order"),"502":("REFUND_PROVIDER_FAILED","The payment provider declined the refund; no money was moved")}),
 ("get","/refunds","Returns & refunds","Refunds waiting for a second approver or a provider answer","SUPPORT|ADMIN",None,{"query":["page","pageSize"]}),
 ("post","/refunds/{id}/decision","Returns & refunds","Approve (must be a different person) or decline a refund above 500 USD","SUPPORT|ADMIN","RefundDecision",{"200":"RefundResult","409":("REFUND_ALREADY_DECIDED","This refund is SUCCEEDED")}),
 ("post","/refunds/{id}/recheck","Returns & refunds","Ask the provider again about an unconfirmed refund (same key, never pays twice)","SUPPORT|ADMIN",None,{"200":"RefundResult","409":("REFUND_NOT_UNSETTLED","This refund is SUCCEEDED"),"502":("REFUND_OUTCOME_UNKNOWN","The payment provider did not confirm this refund. Check it again before issuing another")}),
 ("post","/reviews","Reviews","Verified-purchase review","CUSTOMER","Review",{"409":("ALREADY_REVIEWED","You have already reviewed this product")}),
 ("patch","/admin/reviews/{id}","Reviews","Hide/publish a review","ADMIN","ReviewStatus",{}),
 ("get","/coupons","Promotions","List coupons (sellers: own)","SELLER|ADMIN",None,{}),
 ("post","/coupons","Promotions","Create coupon","SELLER|ADMIN","Coupon",{}),
 ("post","/coupons/{id}/deactivate","Promotions","Deactivate coupon","SELLER|ADMIN",None,{}),
 ("get","/seller/commissions","Settlements","My commission lines","SELLER",None,{}),
 ("get","/seller/settlements","Settlements","My settlements","SELLER",None,{}),
 ("get","/admin/settlements","Settlements","All settlements","ADMIN",None,{}),
 ("post","/admin/settlements/run","Settlements","Run settlement for a period (idempotent)","ADMIN","SettlementRun",{}),
 ("post","/admin/settlements/{id}/mark-paid","Settlements","Mark settlement paid","ADMIN",None,{}),
 ("post","/support/tickets","Support","Open a ticket","any","Ticket",{}),
 ("get","/support/tickets","Support","Tickets (customer: own)","any",None,{}),
 ("patch","/support/tickets/{id}","Support","Update ticket","SUPPORT|ADMIN","TicketPatch",{}),
 ("get","/support/customers","Support","Customer lookup (audited)","SUPPORT|ADMIN",None,{"query":["q"]}),
 ("get","/support/customers/{id}","Support","Customer 360 (audited)","SUPPORT|ADMIN",None,{}),
 ("post","/disputes","Support","Open a dispute on own order","CUSTOMER","Dispute",{}),
 ("get","/disputes","Support","Dispute queue","SUPPORT|ADMIN",None,{}),
 ("patch","/disputes/{id}","Support","Update dispute","SUPPORT|ADMIN","DisputePatch",{}),
 ("get","/admin/users","Admin","User management","ADMIN",None,{}),
 ("patch","/admin/users/{id}","Admin","Change role/status (not self)","ADMIN","UserPatch",{}),
 ("get","/admin/audit-logs","Admin","Audit trail","ADMIN",None,{}),
 ("get","/admin/ops/reconciliation","Operations","Integrity checks (stock, payments, reservations)","ADMIN",None,{}),
 ("post","/admin/ops/reconciliation/repair-reserved","Operations","Recompute reserved from active reservations (audited)","ADMIN",None,{}),
 ("get","/admin/ops/failed-jobs","Operations","Dead-letter queue + outbox status","ADMIN",None,{}),
 ("post","/admin/ops/failed-jobs/{id}/retry","Operations","Re-enqueue a failed job","ADMIN",None,{}),
 ("get","/admin/feature-flags","Operations","Feature flags","ADMIN",None,{}),
 ("patch","/admin/feature-flags/{key}","Operations","Toggle feature flag (AI kill switch)","ADMIN","Flag",{}),
 ("get","/admin/analytics/overview","Analytics","Marketplace KPIs, revenue, health","ADMIN",None,{}),
 ("get","/seller/analytics","Analytics","Seller BI","SELLER",None,{}),
 ("get","/warehouse/overview","Analytics","Warehouse command centre","WAREHOUSE|ADMIN",None,{}),
 ("get","/support/overview","Analytics","Support operations overview","SUPPORT|ADMIN",None,{}),
 ("get","/notifications","Notifications","My notifications","any",None,{}),
 ("post","/notifications/{id}/read","Notifications","Mark read","any",None,{}),
 ("post","/ai/assistant/chat","AI","Grounded assistant (SSE stream: meta, token, sources, done)","any","Chat",{"stream":True,"503":("AI_UNAVAILABLE","The AI assistant is temporarily unavailable. All store features keep working normally.")}),
 ("get","/ai/conversations","AI","My conversations","any",None,{}),
 ("get","/ai/conversations/{id}","AI","Conversation with sources and feedback","any",None,{}),
 ("post","/ai/messages/{id}/feedback","AI","Thumbs up/down + correction","any","Feedback",{}),
 ("post","/ai/agent/runs","AI","Start a bounded return-resolution agent run","any","AgentRun",{}),
 ("get","/ai/agent/runs/{id}","AI","Agent run state, tool calls, approvals","any",None,{}),
 ("post","/ai/agent/runs/{id}/confirm","AI","Approve/reject a proposed agent action (human-in-the-loop)","any","AgentDecision",{}),
 ("get","/ai/approvals","AI","Pending approvals queue","SUPPORT|ADMIN",None,{}),
 ("get","/recommendations","AI","Recommendations with explanation; SQL fallback when AI is unavailable","public",None,{"query":["productId","category","limit"]}),
]

S = {  # component schemas (concise but typed)
 "Error": {"type":"object","required":["error"],"properties":{"error":{"type":"object","required":["code","message","requestId"],"properties":{"code":{"type":"string"},"message":{"type":"string"},"details":{},"requestId":{"type":"string"}}}}},
 "Money": {"type":"integer","description":"Integer minor units (cents). Never floats.","example":4927},
 "User": {"type":"object","properties":{"id":{"type":"string","format":"uuid"},"email":{"type":"string"},"fullName":{"type":"string"},"role":{"type":"string","enum":["CUSTOMER","SELLER","WAREHOUSE","SUPPORT","ADMIN"]},"sellerId":{"type":["string","null"]}}},
 "TokenPair": {"type":"object","properties":{"accessToken":{"type":"string"},"refreshToken":{"type":"string"}}},
 "AuthResult": {"type":"object","properties":{"user":{"$ref":"#/components/schemas/User"},"accessToken":{"type":"string"},"refreshToken":{"type":"string"}}},
 "Register": {"type":"object","required":["email","password","fullName"],"properties":{"email":{"type":"string","format":"email"},"password":{"type":"string","minLength":10,"description":"letters + digits"},"fullName":{"type":"string"}},"example":{"email":"chloe@example.com","password":"Emerald2026pass","fullName":"Chloe Carter"}},
 "Login": {"type":"object","required":["email","password"],"properties":{"email":{"type":"string"},"password":{"type":"string"}},"example":{"email":"customer@marketsphere.test","password":"Marketsphere#2026"}},
 "Refresh": {"type":"object","required":["refreshToken"],"properties":{"refreshToken":{"type":"string"}}},
 "ForgotPassword": {"type":"object","properties":{"email":{"type":"string"}}},
 "ResetPassword": {"type":"object","properties":{"token":{"type":"string"},"password":{"type":"string"}}},
 "VariantInput": {"type":"object","required":["sku","name","priceMinor"],"properties":{"sku":{"type":"string","pattern":"^[A-Z0-9-]{3,40}$"},"name":{"type":"string"},"priceMinor":{"$ref":"#/components/schemas/Money"},"compareAtMinor":{"$ref":"#/components/schemas/Money"},"attributes":{"type":"object","additionalProperties":{"type":"string"}}}},
 "VariantPatch": {"type":"object","properties":{"priceMinor":{"type":"integer"},"isActive":{"type":"boolean"}}},
 "ProductCreate": {"type":"object","required":["title","categorySlug","variants"],"properties":{"title":{"type":"string"},"description":{"type":"string"},"categorySlug":{"type":"string"},"brand":{"type":"string"},"imageUrl":{"type":"string"},"variants":{"type":"array","items":{"$ref":"#/components/schemas/VariantInput"}}},
   "example":{"title":"Emerald Desk Lamp","categorySlug":"home-living","brand":"Lumen","variants":[{"sku":"LMN-LAMP-BR","name":"Brass","priceMinor":8900}]}},
 "ProductUpdate": {"type":"object","properties":{"title":{"type":"string"},"description":{"type":"string"},"brand":{"type":"string"},"status":{"type":"string","enum":["DRAFT","ACTIVE","ARCHIVED"]}}},
 "Product": {"type":"object","properties":{"id":{"type":"string"},"title":{"type":"string"},"status":{"type":"string"}}},
 "ProductList": {"type":"object","properties":{"data":{"type":"array","items":{"type":"object"}},"meta":{"$ref":"#/components/schemas/PageMeta"}}},
 "ProductDetail": {"type":"object","properties":{"id":{"type":"string"},"title":{"type":"string"},"variants":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"sku":{"type":"string"},"price_minor":{"type":"integer"},"available":{"type":"integer"}}}}}},
 "PageMeta": {"type":"object","properties":{"page":{"type":"integer"},"pageSize":{"type":"integer"},"total":{"type":"integer"},"totalPages":{"type":"integer"}}},
 "Moderation": {"type":"object","required":["status","reason"],"properties":{"status":{"type":"string","enum":["ACTIVE","BLOCKED"]},"reason":{"type":"string"}}},
 "SellerApplication": {"type":"object","required":["businessName","taxId","contactPhone"],"properties":{"businessName":{"type":"string"},"taxId":{"type":"string"},"contactPhone":{"type":"string"},"description":{"type":"string"}}},
 "Decision": {"type":"object","properties":{"decision":{"type":"string","enum":["APPROVE","REJECT"]},"note":{"type":"string"},"commissionBps":{"type":"integer","maximum":5000}}},
 "SellerPatch": {"type":"object","properties":{"status":{"type":"string","enum":["APPROVED","SUSPENDED"]},"commissionBps":{"type":"integer"}}},
 "CartItem": {"type":"object","required":["variantId","quantity"],"properties":{"variantId":{"type":"string","format":"uuid"},"quantity":{"type":"integer","minimum":1,"maximum":20}}},
 "CartQty": {"type":"object","properties":{"quantity":{"type":"integer","minimum":0,"maximum":20}}},
 "Cart": {"type":"object","properties":{"items":{"type":"array","items":{"type":"object"}},"subtotalMinor":{"type":"integer"},"itemCount":{"type":"integer"}}},
 "Quote": {"type":"object","required":["country"],"properties":{"country":{"type":"string","example":"US"},"couponCode":{"type":"string"}}},
 "Address": {"type":"object","required":["fullName","line1","city","state","postalCode","country"],"properties":{"fullName":{"type":"string"},"line1":{"type":"string"},"line2":{"type":"string"},"city":{"type":"string"},"state":{"type":"string"},"postalCode":{"type":"string"},"country":{"type":"string","minLength":2,"maxLength":2}}},
 "Checkout": {"type":"object","required":["shippingAddress"],"properties":{"shippingAddress":{"$ref":"#/components/schemas/Address"},"couponCode":{"type":"string"}},
   "example":{"shippingAddress":{"fullName":"Chloe Carter","line1":"221B Market Street","city":"Springfield","state":"IL","postalCode":"62701","country":"US"},"couponCode":"WELCOME10"}},
 "Order": {"type":"object","properties":{"id":{"type":"string"},"orderNumber":{"type":"string","example":"MS-100035"},"status":{"type":"string","enum":["PENDING_PAYMENT","PAID","PROCESSING","PARTIALLY_SHIPPED","SHIPPED","DELIVERED","CANCELLED","RETURN_REQUESTED","PARTIALLY_REFUNDED","REFUNDED"]},"subtotalMinor":{"type":"integer"},"discountMinor":{"type":"integer"},"shippingMinor":{"type":"integer"},"taxMinor":{"type":"integer"},"totalMinor":{"type":"integer"},"reservationExpiresAt":{"type":"string","format":"date-time"},"items":{"type":"array","items":{"type":"object"}},"history":{"type":"array","items":{"type":"object"}},"payment":{"type":"object"}}},
 "Shipment": {"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{"orderItemId":{"type":"string"},"quantity":{"type":"integer"}}}}}},
 "SandboxConfirm": {"type":"object","properties":{"orderId":{"type":"string"},"outcome":{"type":"string","enum":["success","decline"]}}},
 "SandboxShip": {"type":"object","properties":{"status":{"type":"string","enum":["IN_TRANSIT","OUT_FOR_DELIVERY","DELIVERED","EXCEPTION"]}}},
 "PaymentEvent": {"type":"object","required":["id","type","data","created"],"properties":{"id":{"type":"string","description":"Provider event id — UNIQUE; replays are acknowledged with duplicate=true"},"type":{"type":"string","enum":["payment.succeeded","payment.failed","refund.succeeded"]},"created":{"type":"integer"},"data":{"type":"object","properties":{"paymentId":{"type":"string"},"amountMinor":{"type":"integer"},"currency":{"type":"string"}}}},
   "example":{"id":"evt_3f9a...","type":"payment.succeeded","created":1765560000,"data":{"paymentId":"pi_a1b2c3","amountMinor":4927,"currency":"USD"}}},
 "ShippingEvent": {"type":"object","properties":{"id":{"type":"string"},"trackingNumber":{"type":"string"},"status":{"type":"string"},"occurredAt":{"type":"string"}}},
 "WebhookResult": {"type":"object","properties":{"duplicate":{"type":"boolean"},"action":{"type":"string","enum":["order_paid","payment_failed","auto_refund","refund_confirmed","amount_mismatch","none","ignored"]}}},
 "StockAdjust": {"type":"object","required":["variantId","warehouseId","delta","reason"],"properties":{"variantId":{"type":"string"},"warehouseId":{"type":"string"},"delta":{"type":"integer"},"reason":{"type":"string","enum":["RECEIPT","ADJUSTMENT","DAMAGE","CYCLE_COUNT"]},"reference":{"type":"string"}}},
 "ReturnRequest": {"type":"object","properties":{"orderId":{"type":"string"},"items":{"type":"array","items":{"type":"object","properties":{"orderItemId":{"type":"string"},"quantity":{"type":"integer"}}}},"reason":{"type":"string"}}},
 "ReturnAction": {"type":"object","properties":{"action":{"type":"string","enum":["approve","reject","receive"]},"note":{"type":"string"}}},
 "Refund": {"type":"object","properties":{"orderId":{"type":"string"},"amountMinor":{"type":"integer"},"reason":{"type":"string"}}},
 "RefundDecision": {"type":"object","required":["decision"],"properties":{"decision":{"type":"string","enum":["APPROVE","REJECT"]}}},
 "RefundResult": {"type":"object","properties":{"id":{"type":"string"},"amount_minor":{"$ref":"#/components/schemas/Money"},"currency":{"type":"string"},"status":{"type":"string","enum":["AWAITING_APPROVAL","PENDING","UNKNOWN","SUCCEEDED","FAILED","REJECTED"]},"created_by":{"type":["string","null"]},"approved_by":{"type":["string","null"]},"provider_refund_id":{"type":["string","null"]}}},
 "Review": {"type":"object","properties":{"productId":{"type":"string"},"rating":{"type":"integer","minimum":1,"maximum":5},"title":{"type":"string"},"body":{"type":"string"}}},
 "ReviewStatus": {"type":"object","properties":{"status":{"type":"string","enum":["PUBLISHED","HIDDEN"]}}},
 "Coupon": {"type":"object","properties":{"code":{"type":"string"},"type":{"type":"string","enum":["PERCENT","FIXED"]},"value":{"type":"integer"},"minSubtotalMinor":{"type":"integer"},"maxRedemptions":{"type":"integer"},"perUserLimit":{"type":"integer"}}},
 "SettlementRun": {"type":"object","properties":{"periodStart":{"type":"string","format":"date"},"periodEnd":{"type":"string","format":"date"}}},
 "Ticket": {"type":"object","properties":{"subject":{"type":"string"},"body":{"type":"string"},"orderId":{"type":"string"}}},
 "TicketPatch": {"type":"object","properties":{"status":{"type":"string"},"priority":{"type":"string"}}},
 "Dispute": {"type":"object","properties":{"orderId":{"type":"string"},"type":{"type":"string"},"description":{"type":"string"}}},
 "DisputePatch": {"type":"object","properties":{"status":{"type":"string"},"resolution":{"type":"string"}}},
 "UserPatch": {"type":"object","properties":{"status":{"type":"string"},"role":{"type":"string"}}},
 "Flag": {"type":"object","properties":{"enabled":{"type":"boolean"},"note":{"type":"string"}}},
 "Chat": {"type":"object","required":["message"],"properties":{"conversationId":{"type":"string"},"message":{"type":"string","maxLength":2000}},"example":{"message":"What is the return window for headphones?"}},
 "Feedback": {"type":"object","properties":{"rating":{"type":"integer","enum":[1,-1]},"correction":{"type":"string"}}},
 "AgentRun": {"type":"object","properties":{"goal":{"type":"string"},"orderNumber":{"type":"string"}},"example":{"goal":"Return the damaged item from my order","orderNumber":"MS-100012"}},
 "AgentDecision": {"type":"object","properties":{"approvalId":{"type":"string"},"decision":{"type":"string","enum":["APPROVE","REJECT"]},"note":{"type":"string"}}},
}

paths = {}
for method, path, tag, summary, auth, body, extra in R:
    op = {"tags":[tag],"summary":summary,"operationId":re.sub(r'[^a-zA-Z0-9]+','_',f"{method}_{path}").strip('_')}
    params = [{"name":p,"in":"path","required":True,"schema":{"type":"string"}} for p in re.findall(r"{(\w+)}", path)]
    params += [{"name":q,"in":"query","schema":{"type":"string"}} for q in extra.get("query",[])]
    if extra.get("idem"): params.append({"name":"Idempotency-Key","in":"header","required":True,"schema":{"type":"string","minLength":8,"maxLength":100},"description":"Replaying the same key returns the original result (200) instead of repeating the operation."})
    if auth == "signature": params.append({"name":"MS-Signature","in":"header","required":True,"schema":{"type":"string"},"description":"t=<unix>,v1=<hex HMAC-SHA256(secret, t + '.' + rawBody)>; 5-minute tolerance"})
    if params: op["parameters"] = params
    if auth not in ("public","signature"): op["security"] = [{"bearerAuth":[]}]
    else: op["security"] = []
    op["description"] = f"Roles: {auth}." + (" Responds with text/event-stream." if extra.get("stream") else "")
    if body == "multipart": op["requestBody"] = {"required":True,"content":{"multipart/form-data":{"schema":{"type":"object","properties":{"file":{"type":"string","format":"binary"}}}}}}
    elif body: op["requestBody"] = {"required":True,"content":{"application/json":{"schema":{"$ref":f"#/components/schemas/{body}"}}}}
    resp = {}
    ok_code = next((k for k in ("201","202","200") if k in extra), "200")
    sch = extra.get(ok_code)
    content = {"text/event-stream":{"schema":{"type":"string"},"example":"event: meta\ndata: {\"correlationId\":\"...\"}\n\nevent: token\ndata: {\"text\":\"Returns\"}\n\nevent: sources\ndata: [...]\n\nevent: done\ndata: {}\n"}} if extra.get("stream") else \
              {"application/json":{"schema":{"type":"object","properties":{"data":{"$ref":f"#/components/schemas/{sch}"} if isinstance(sch,str) else {}}}}}
    resp[ok_code] = {"description":"Success","content":content}
    for k,v in extra.items():
        if isinstance(v, tuple): resp[k[:3]] = err(v[1], v[0], v[1])
    if auth not in ("public","signature"): resp.setdefault("401", COMMON["401"])
    if auth not in ("public","signature","any"): resp.setdefault("403", COMMON["403"])
    if body: resp.setdefault("422", COMMON["422"])
    resp.setdefault("429", COMMON["429"])
    op["responses"] = dict(sorted(resp.items()))
    paths.setdefault("/api/v1"+path, {})[method] = op
paths["/health/live"] = {"get":{"tags":["Operations"],"summary":"Liveness","security":[],"responses":{"200":{"description":"alive"}}}}
paths["/health/ready"] = {"get":{"tags":["Operations"],"summary":"Readiness (DB required; Redis/AI reported as degraded)","security":[],"responses":{"200":{"description":"ready"},"503":{"description":"not ready"}}}}
paths["/metrics"] = {"get":{"tags":["Operations"],"summary":"Prometheus metrics (internal network only)","security":[],"responses":{"200":{"description":"text/plain"}}}}

spec = {"openapi":"3.1.0",
 "info":{"title":"MarketSphere Commerce API","version":"1.0.0","description":"Multi-vendor commerce, inventory and order platform.\n\n"
  "**Conventions**: base path `/api/v1` (URL versioning); JSON envelope `{data, meta?}`; errors `{error:{code,message,details?,requestId}}`; "
  "money as integer minor units; `X-Request-Id` echoed on every response; pagination `page`/`pageSize` (max 100); "
  "`Idempotency-Key` required on checkout, shipments, stock adjustments and manual refunds.\n\n"
  "**Rate limits**: global 600/min/IP; auth 10/min per IP+email; checkout 20/min; AI 20/min per user; uploads 10/min.\n\n"
  "**Sandbox**: payment and shipping providers are deterministic sandbox adapters — no real money or parcels move."},
 "servers":[{"url":"http://localhost:4000","description":"Local (docker compose)"}],
 "components":{"securitySchemes":{"bearerAuth":{"type":"http","scheme":"bearer","bearerFormat":"JWT","description":"15-minute HS256 access token; refresh via /auth/refresh"}},"schemas":S},
 "paths":paths}

import yaml  # PyYAML
class NoAlias(yaml.SafeDumper):
    def ignore_aliases(self, data): return True
out = ROOT/"apps/api/openapi/openapi.yaml"; out.parent.mkdir(parents=True, exist_ok=True)
out.write_text("# GENERATED by infra/scripts/gen_api_docs.py — edit the route table there.\n" + yaml.dump(spec, Dumper=NoAlias, sort_keys=False, allow_unicode=True, width=140))

# Postman collection v2.1 with auth/idempotency variables and example bodies
def example_for(name):
    s = S.get(name, {}); return s.get("example") or {k: (v.get("example") if isinstance(v, dict) and "example" in v else "") for k,v in s.get("properties",{}).items()}
folders = {}
for method, path, tag, summary, auth, body, extra in R:
    url = "{{baseUrl}}/api/v1" + re.sub(r"{(\w+)}", r"{{\1}}", path)
    headers = [{"key":"Content-Type","value":"application/json"}]
    if extra.get("idem"): headers.append({"key":"Idempotency-Key","value":"{{$guid}}"})
    item = {"name":summary,"request":{"method":method.upper(),"header":headers,"url":{"raw":url,"host":["{{baseUrl}}"],"path":("api/v1"+re.sub(r"{(\w+)}", r"{{\1}}", path)).split("/")}}}
    if auth not in ("public","signature"): item["request"]["auth"] = {"type":"bearer","bearer":[{"key":"token","value":"{{accessToken}}","type":"string"}]}
    if body and body != "multipart": item["request"]["body"] = {"mode":"raw","raw":json.dumps(example_for(body), indent=2)}
    if body == "multipart": item["request"]["body"] = {"mode":"formdata","formdata":[{"key":"file","type":"file","src":""}]}
    if path == "/auth/login": item["event"] = [{"listen":"test","script":{"exec":["const d = pm.response.json().data; if (d) { pm.collectionVariables.set('accessToken', d.accessToken); pm.collectionVariables.set('refreshToken', d.refreshToken); }"]}}]
    folders.setdefault(tag, []).append(item)
coll = {"info":{"name":"MarketSphere API","schema":"https://schema.getpostman.com/json/collection/v2.1.0/collection.json","description":"Generated from the same route table as openapi.yaml. Run 'Log in' first; the token is captured automatically."},
 "variable":[{"key":"baseUrl","value":"http://localhost:4000"},{"key":"accessToken","value":""},{"key":"refreshToken","value":""},{"key":"id","value":""},{"key":"variantId","value":""},{"key":"provider","value":"sandbox"},{"key":"trackingNumber","value":""},{"key":"key","value":"ai.assistant"}],
 "item":[{"name":k,"item":v} for k,v in folders.items()]}
(ROOT/"docs/api").mkdir(parents=True, exist_ok=True)
(ROOT/"docs/api/MarketSphere.postman_collection.json").write_text(json.dumps(coll, indent=2))
print(f"wrote {len(R)} operations")
