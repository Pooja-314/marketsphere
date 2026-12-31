"""In-memory stand-in for the Express API used by agent/tool tests. It enforces the same ownership rules as Express
(customers see only their orders; refunds only for SUPPORT/ADMIN) and honours Idempotency-Key, so tests can prove the
AI layer never bypasses business authorization and never duplicates writes."""
import json
import uuid

import httpx

TOKENS = {"tok-customer": ("customer", "CUSTOMER"), "tok-customer2": ("customer2", "CUSTOMER"), "tok-support": ("support", "SUPPORT"),
          "tok-support2": ("support2", "SUPPORT"), "tok-admin": ("admin", "ADMIN")}


class FakeExpress:
    def __init__(self):
        self.calls: list[tuple[str, str, dict]] = []
        o1, o2, o3 = (str(uuid.uuid4()) for _ in range(3))
        self.orders = {
            o1: {"id": o1, "orderNumber": "MS-100001", "owner": "customer", "status": "DELIVERED", "totalMinor": 34900,
                 "items": [{"id": str(uuid.uuid4()), "sku": "SKU-0000", "product_title": "Emerald Chronograph Watch", "quantity": 1}],
                 "shipments": [{"carrier": "SandboxExpress", "tracking_number": "SBX1", "status": "DELIVERED"}], "returns": [], "eligible": True},
            o2: {"id": o2, "orderNumber": "MS-100002", "owner": "customer", "status": "PAID", "totalMinor": 5900,
                 "items": [{"id": str(uuid.uuid4()), "sku": "SKU-0004", "product_title": "Olive Wood Serving Board", "quantity": 1}], "shipments": [], "returns": [], "eligible": False},
            o3: {"id": o3, "orderNumber": "MS-100003", "owner": "customer2", "status": "DELIVERED", "totalMinor": 12900,
                 "items": [{"id": str(uuid.uuid4()), "sku": "SKU-0001", "product_title": "Gold Signet Ring", "quantity": 1}], "shipments": [], "returns": [], "eligible": True},
        }
        self.returns: dict[str, dict] = {}
        self.refunds_by_key: dict[str, dict] = {}
        self.fail_refunds = False
        self.refund_status = "SUCCEEDED"  # or AWAITING_APPROVAL / UNKNOWN

    def _who(self, req):
        return TOKENS.get(req.headers.get("authorization", "").removeprefix("Bearer "))

    def _visible(self, who, o):
        return who[1] in {"SUPPORT", "ADMIN"} or o["owner"] == who[0]

    def handler(self, req: httpx.Request) -> httpx.Response:
        who = self._who(req)
        body = json.loads(req.content) if req.content else {}
        self.calls.append((req.method, req.url.path, {"idem": req.headers.get("idempotency-key"), **body}))
        if not who:
            return httpx.Response(401, json={"error": {"code": "UNAUTHORIZED", "message": "auth"}})
        p = req.url.path.removeprefix("/api/v1")
        if req.method == "GET" and p == "/orders":
            q = req.url.params.get("q", "")
            rows = [{"id": o["id"], "order_number": o["orderNumber"]} for o in self.orders.values() if self._visible(who, o) and q in o["orderNumber"]]
            return httpx.Response(200, json={"data": rows})
        parts = p.strip("/").split("/")
        if parts[0] == "orders" and len(parts) >= 2:
            o = self.orders.get(parts[1])
            if not o or not self._visible(who, o):
                return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "Order not found"}})
            if len(parts) == 2:
                return httpx.Response(200, json={"data": {k: v for k, v in o.items() if k not in {"owner", "eligible"}}})
            if parts[2] == "return-eligibility":
                lines = [{"orderItemId": i["id"], "sku": i["sku"], "title": i["product_title"], "returnableQty": 0 if o["returns"] else i["quantity"]} for i in o["items"]]
                el = o["eligible"] and not o["returns"]
                return httpx.Response(200, json={"data": {"orderId": o["id"], "orderNumber": o["orderNumber"], "eligible": el, "deadline": "2027-01-10T00:00:00Z",
                                                          "reasons": [] if el else [f"Order status is {o['status']}; returns open after delivery"], "lines": lines, "policy": "return-policy@v1 (30 days from delivery)"}})
        if p == "/returns" and req.method == "POST":
            o = self.orders.get(body["orderId"])
            if who[1] != "CUSTOMER" or not o or o["owner"] != who[0]:
                return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "Order not found"}})
            if o["returns"]:
                return httpx.Response(422, json={"error": {"code": "RETURN_QTY_EXCEEDED", "message": "already returned"}})
            rid = str(uuid.uuid4())
            self.returns[rid] = {"id": rid, "order_id": o["id"], "status": "REQUESTED"}
            o["returns"].append({"id": rid, "status": "REQUESTED"})
            return httpx.Response(201, json={"data": self.returns[rid]})
        if p == "/returns" and req.method == "GET":
            if who[1] not in {"SUPPORT", "ADMIN"}:
                return httpx.Response(200, json={"data": [r for r in self.returns.values() if self.orders[r["order_id"]]["owner"] == who[0]]})
            return httpx.Response(200, json={"data": list(self.returns.values())})
        if len(parts) == 3 and parts[0] == "returns" and parts[2] == "refund":
            if who[1] not in {"SUPPORT", "ADMIN"}:
                return httpx.Response(403, json={"error": {"code": "FORBIDDEN", "message": "no permission"}})
            if self.fail_refunds:
                return httpx.Response(502, json={"error": {"code": "REFUND_PROVIDER_FAILED", "message": "declined"}})
            if self.refund_status == "UNKNOWN":
                return httpx.Response(502, json={"error": {"code": "REFUND_OUTCOME_UNKNOWN", "message": "not confirmed"}})
            if self.refund_status != "SUCCEEDED":
                return httpx.Response(202, json={"data": {"id": str(uuid.uuid4()), "amount_minor": 34900, "status": self.refund_status}})
            key = f"{parts[1]}"  # Express derives the refund key from the return id (exactly-once per return)
            if key not in self.refunds_by_key:
                self.refunds_by_key[key] = {"id": str(uuid.uuid4()), "amount_minor": 34900, "status": "SUCCEEDED"}
                self.returns[parts[1]]["status"] = "REFUNDED"
            return httpx.Response(201, json={"data": self.refunds_by_key[key]})
        return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "route"}})

    def approve_return(self, order_number: str) -> str:
        o = next(o for o in self.orders.values() if o["orderNumber"] == order_number)
        rid = str(uuid.uuid4())
        self.returns[rid] = {"id": rid, "order_id": o["id"], "status": "APPROVED"}
        o["returns"].append({"id": rid, "status": "APPROVED"})
        return rid

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    def count(self, method: str, suffix: str) -> int:
        return sum(1 for m, p, _ in self.calls if m == method and p.endswith(suffix))
