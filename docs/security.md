# Security

## Controls
| Area | Control | Where / evidence |
|---|---|---|
| Passwords | scrypt (N=2^15, r=8, p=1) with per-user salt, constant-time compare; policy ≥10 chars with letter + digit; dummy hash on unknown users (timing) | `lib/password.ts`, `auth.test.ts` |
| Brute force | 5 failures → 15-min lock (423); auth limiter 10/min per IP+email; nginx `auth` zone | `auth.test.ts`, `platform.test.ts` (429) |
| Tokens | HS256 access JWT (15 min, `jti`, issuer, algorithm pinned); refresh tokens random 48 bytes, **stored hashed**, rotated on every use, **reuse revokes the family**; logout denylists the access `jti` | `lib/tokens.ts`, `auth.test.ts` |
| Session storage | refresh token only in an `httpOnly`, `SameSite=strict`, `Secure` (prod) cookie scoped to `/api/session`; access token in memory | `apps/web/src/lib/bff.ts` |
| Password reset | 30-min single-use hashed token; always 202 (no account enumeration); resets revoke all sessions | `auth.test.ts` |
| RBAC | permission map shared by API and UI; every route declares permissions | `packages/shared/src/roles.ts` |
| Resource authorization | seller ownership on products/variants/inventory/coupons/settlements; customer order privacy; sellers see only their own lines and no PII; non-owners get 404 | `authorization.test.ts`, drill 8 |
| Admin safety | admins cannot change their own role/status; suspension revokes sessions; sensitive actions audited | `admin.ts`, audit log |
| Input validation | Zod on every body/query (trim, length, regex, enums); Pydantic in Python; parameterised SQL only; JSON size limits | `middleware/validate.ts`, `catalog-sellers.test.ts` (SQLi string) |
| Uploads | 5 MB cap, magic-byte sniffing (client MIME ignored), server-generated keys, path-traversal guard, files mode 0600, owner checks, DB `CHECK` on type/size | `adapters/storage.ts`, `catalog-sellers.test.ts` |
| Secure checkout | server-side pricing (client prices ignored); idempotency keys; coupon abuse limits under row locks; signed webhooks with replay window | `checkout.test.ts`, `payments.test.ts` |
| Transport & headers | Helmet (CSP, nosniff, frame-deny via CSP), `x-powered-by` off, CORS allowlist, HSTS at nginx, TLS 1.2+ | `platform.test.ts`, `infra/nginx/nginx.conf` |
| Errors & logs | uniform error envelope, no stack traces, request IDs; pino redacts `authorization`, cookies, passwords and tokens; pg errors logged as message + code only | `errorHandler.ts`, `logger.ts` |
| Secrets | env only (`.env.example` placeholders), Zod-validated at boot (min lengths), never baked into images, gitleaks in CI | `config.ts`, `ci.yml` |
| Service-to-service | AI service requires a service token + HMAC-signed short-lived user context; not exposed publicly | `app/security.py` |
| Supply chain | `npm audit`, `pip-audit`, Trivy fs, CodeQL, Dependabot; Next.js pinned to a patched release (15.0.4 had CVE-2025-66478) | `.github/workflows` |
| Audit | `audit_logs` (actor, role, action, entity, request id, IP, metadata) for auth events, catalog, moderation, inventory, refunds, returns, settlements, flags, ops repairs, support lookups | Admin → Audit log |

## OWASP Top 10 (2021) mapping
A01 Broken access control → RBAC + ownership + 404s (tests) · A02 Crypto failures → scrypt, hashed refresh/reset tokens, TLS · A03 Injection → parameterised SQL, Zod, output sanitisation for AI · A04 Insecure design → state machines, idempotency, DB constraints · A05 Misconfiguration → Helmet, CORS allowlist, internal networks, non-root containers · A06 Vulnerable components → audits/scans/Dependabot · A07 Auth failures → lockout, rotation, reuse detection · A08 Integrity failures → signed webhooks, checksummed migrations, provenance on images · A09 Logging failures → structured logs, audit log, alerts · A10 SSRF → no user-supplied URLs fetched; AI tools restricted to fixed internal paths.

AI-specific threat model: [ai/README.md#threat-model-ai-features](ai/README.md#threat-model-ai-features).

## Responsible use
Synthetic data only; sandbox payment/shipping; no real KYC (seller "documents" are stored but not verified by a third party). A real deployment would need PCI scope review (a hosted payment page keeps card data out of scope), GDPR/DPDP data-subject processes, and a KYC provider.
