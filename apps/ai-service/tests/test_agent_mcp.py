import asyncio

import pytest

from app import tools
from app.agent import workflow
from app.db import pool
from app.llm.providers import MockProvider, reset_llm
from app.security import UserContext
from app.tools import ExpressClient, ToolError, run_tool
from tests.conftest import IDS, headers
from tests.fake_express import FakeExpress


@pytest.fixture(autouse=True)
def fx():
    f = FakeExpress()
    tools.TEST_TRANSPORT = f.transport()
    reset_llm(MockProvider())
    yield f
    tools.TEST_TRANSPORT = None


async def start(client, goal, h=None, order=None):
    r = await client.post("/v1/agent/runs", json={"goal": goal, **({"orderNumber": order} if order else {})}, headers=h or headers())
    assert r.status_code == 200, r.text
    return r.json()["data"]


async def decide(client, run, decision, h):
    return await client.post(f"/v1/agent/runs/{run['id']}/decision", json={"approvalId": run["approvals"][0]["id"], "decision": decision}, headers=h)


async def test_customer_return_needs_own_confirmation_and_is_idempotent(client, fx):
    run = await start(client, "My watch from MS-100001 arrived scratched, I want to return it")
    assert run["state"] == "AWAITING_APPROVAL" and run["intent"]["intent"] == "RETURN_REQUEST"
    assert [c["tool"] for c in run["toolCalls"]] == ["find_order", "check_return_eligibility", "search_policies"]
    assert run["approvals"][0]["risk_level"] == "SELF_SERVICE" and fx.count("POST", "/returns") == 0  # nothing written yet
    assert (await decide(client, run, "APPROVE", headers(user="customer2"))).status_code == 403  # someone else can't confirm
    r = await decide(client, run, "APPROVE", headers())
    assert r.json()["data"]["state"] == "COMPLETED"
    again = await decide(client, run, "APPROVE", headers())  # double click / retry
    assert again.json()["data"]["replayed"] is True
    assert fx.count("POST", "/returns") == 1
    async with pool().connection() as c:
        ap = await (await c.execute("SELECT status, decided_by, requested_by FROM human_approvals WHERE id = %s", (run["approvals"][0]["id"],))).fetchone()
    assert ap["status"] == "EXECUTED" and str(ap["decided_by"]) == IDS["customer"]


async def test_ineligible_order_completes_without_proposing_anything(client, fx):
    run = await start(client, "I want to return the board from MS-100002")
    assert run["state"] == "COMPLETED" and "returns open after delivery" in run["summary"] and run["approvals"] == []


async def test_repeated_approvals_beyond_pool_size_execute_once_and_leak_nothing(client, fx):
    """Regression: the replay path opened a second connection while holding the first, so repeats starved the pool."""
    run = await start(client, "I want to return order MS-100001")
    repeats = pool().max_size * 3
    responses = await asyncio.wait_for(asyncio.gather(*(decide(client, run, "APPROVE", headers()) for _ in range(repeats))), timeout=15)
    assert {r.status_code for r in responses} == {200}
    assert sum("replayed" not in r.json()["data"] for r in responses) == 1
    assert fx.count("POST", "/returns") == 1
    async with pool().connection() as c:  # still usable, and every other connection is back
        await c.execute("SELECT 1")
        stats = pool().get_stats()
        assert stats["pool_size"] - stats["pool_available"] == 1 and stats.get("requests_waiting", 0) == 0


async def test_a_stranger_cannot_read_a_run_by_replaying_its_decision(client, fx):
    run = await start(client, "I want to return order MS-100001")
    assert (await decide(client, run, "APPROVE", headers())).status_code == 200
    assert (await decide(client, run, "APPROVE", headers(user="customer2"))).status_code == 403


async def test_financial_refund_requires_a_second_staff_approver(client, fx):
    fx.approve_return("MS-100001")
    sup = headers("SUPPORT", "support")
    run = await start(client, "Please process the refund for MS-100001", h=sup)
    assert run["state"] == "AWAITING_APPROVAL" and run["approvals"][0]["risk_level"] == "FINANCIAL"
    assert (await decide(client, run, "APPROVE", sup)).json()["error"]["code"] == "FOUR_EYES_REQUIRED"
    assert (await decide(client, run, "APPROVE", headers())).status_code == 403  # customer cannot approve money movement
    assert fx.count("POST", "/refund") == 0
    queue = await client.get("/v1/agent/approvals", headers=headers("SUPPORT", "support2"))
    assert any(a["execution_id"] == run["id"] for a in queue.json()["data"])
    done = await decide(client, run, "APPROVE", headers("SUPPORT", "support2"))
    assert done.json()["data"]["state"] == "COMPLETED"
    await decide(client, run, "APPROVE", headers("SUPPORT", "support2"))
    refund_calls = [c for c in fx.calls if c[1].endswith("/refund")]
    assert len(refund_calls) == 1 and refund_calls[0][2]["idem"] == f"agent:{run['id']}:issue_return_refund"


async def test_rejection_changes_nothing(client, fx):
    run = await start(client, "Return my watch from MS-100001 please, it is broken")
    r = await decide(client, run, "REJECT", headers())
    assert r.json()["data"]["state"] == "REJECTED" and fx.count("POST", "/returns") == 0


async def test_escalation_paths(client):
    assert (await start(client, "Write me a poem about watches"))["state"] == "ESCALATED"
    assert "order number" in (await start(client, "I want to return something I bought"))["summary"]
    other = await start(client, "Where is my order MS-100003?")  # not the caller's order
    assert other["state"] == "ESCALATED" and "couldn't find" in other["summary"]
    status = await start(client, "Where is my order MS-100001?")
    assert status["state"] == "COMPLETED" and "DELIVERED" in status["summary"]


async def test_failed_write_is_safe(client, fx):
    fx.approve_return("MS-100001")
    fx.fail_refunds = True
    run = await start(client, "approve the refund for MS-100001", h=headers("SUPPORT", "support"))
    r = await decide(client, run, "APPROVE", headers("ADMIN", "admin"))
    assert r.json()["data"]["state"] == "FAILED" and "failed safely" in r.json()["data"]["summary"]


@pytest.mark.parametrize("status,state,words", [("AWAITING_APPROVAL", "ESCALATED", "not complete yet"), ("PENDING", "ESCALATED", "not complete yet"), ("UNKNOWN", "FAILED", "not confirmed")])
async def test_a_refund_without_confirmation_is_never_reported_as_done(client, fx, status, state, words):
    fx.approve_return("MS-100001")
    fx.refund_status = status
    run = await start(client, "approve the refund for MS-100001", h=headers("SUPPORT", "support"))
    done = (await decide(client, run, "APPROVE", headers("SUPPORT", "support2"))).json()["data"]
    assert done["state"] == state and words in done["summary"] and "Done" not in done["summary"] and "No partial changes" not in done["summary"]


async def test_tool_permissions_and_argument_validation(fx):
    cust = UserContext(IDS["customer"], "CUSTOMER", None, "tok-customer")
    api = ExpressClient(cust)
    with pytest.raises(ToolError) as e:
        await run_tool("issue_return_refund", {"returnId": "00000000-0000-0000-0000-000000000000"}, cust, api)
    assert e.value.code == "TOOL_NOT_ALLOWED"
    with pytest.raises(ToolError) as e:
        await run_tool("find_order", {"orderNumber": "MS-1; DROP TABLE orders"}, cust, api)
    assert e.value.code == "INVALID_ARGUMENTS"
    with pytest.raises(ToolError) as e:
        await api.call("GET", "/../admin?x=http://evil")
    assert e.value.code == "INVALID_ARGUMENTS"
    # A forged/absent user token is rejected by the business API, not trusted by the AI layer.
    with pytest.raises(ToolError) as e:
        await run_tool("find_order", {"orderNumber": "MS-100001"}, UserContext(IDS["customer"], "CUSTOMER", None, "tok-forged"), ExpressClient(UserContext(IDS["customer"], "CUSTOMER", None, "tok-forged")))
    assert e.value.code == "FORBIDDEN"
    await api.aclose()


async def test_step_budget_stops_runaway_workflows(client, monkeypatch):
    monkeypatch.setattr(workflow, "MAX_STEPS", 1)
    run = await start(client, "My watch from MS-100001 arrived scratched, I want to return it")
    assert run["state"] == "FAILED" and run["error"] == "STEP_BUDGET_EXCEEDED"


async def test_invalid_structured_output_falls_back_to_rules(client):
    class Junk(MockProvider):
        async def stream(self, messages, max_tokens, usage):
            yield "Sure! The intent is probably a return :)"
    reset_llm(Junk())
    run = await start(client, "I want to return the watch from MS-100001")
    assert run["intent"]["intent"] == "RETURN_REQUEST"


async def test_resume_from_checkpoint(client):
    ctx = UserContext(IDS["customer"], "CUSTOMER", None, "tok-customer")
    async with pool().connection() as c:
        r = await (await c.execute("""INSERT INTO agent_executions(user_id, user_role, workflow, goal, state, prompt_version, correlation_id, checkpoint)
            VALUES (%s,'CUSTOMER','return_resolution','Where is my order MS-100001?','GATHERING','return-agent@v1','crash-test',
            '{"goal":"Where is my order MS-100001?","intent":{"intent":"ORDER_STATUS","orderNumber":"MS-100001","confidence":0.9}}') RETURNING id""", (ctx.id,))).fetchone()
    out = await client.post(f"/v1/agent/runs/{r['id']}/resume", headers=headers())
    assert out.json()["data"]["state"] == "COMPLETED"


async def test_mcp_exposes_only_read_tools(client):
    h = headers()
    init = await client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"}, headers=h)
    assert init.json()["result"]["capabilities"]["tools"] is not None
    names = {t["name"] for t in (await client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, headers=h)).json()["result"]["tools"]}
    assert "search_policies" in names and "issue_return_refund" not in names and "create_return_request" not in names
    call = await client.post("/mcp", json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "search_policies", "arguments": {"query": "return window"}}}, headers=h)
    assert call.json()["result"]["structuredContent"]["hits"][0]["sourceId"] == "policy-returns"
    bad = await client.post("/mcp", json={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "issue_return_refund", "arguments": {}}}, headers=h)
    assert bad.json()["error"]["code"] == -32602
    assert (await client.post("/mcp", json={"jsonrpc": "2.0", "id": 5, "method": "rm -rf"}, headers=h)).json()["error"]["code"] == -32601
