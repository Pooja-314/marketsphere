"""Return-resolution agent: an explicit state machine (LangGraph-equivalent, dependency-free) with typed state.

    PLANNING --classify--> GATHERING --tools--> decide
        decide: ORDER_STATUS          -> COMPLETED (summary)
                RETURN_REQUEST (cust) -> eligible ? AWAITING_APPROVAL(create_return_request, SELF_SERVICE) : COMPLETED(reasons)
                REFUND_REVIEW (staff) -> approved return ? AWAITING_APPROVAL(issue_return_refund, FINANCIAL) : ESCALATED
                UNSUPPORTED / low confidence / missing order -> ESCALATED (human hand-off)
    AWAITING_APPROVAL --approve--> EXECUTING --write tool (idempotency key)--> COMPLETED | FAILED
                      --reject---> REJECTED

Safety properties:
- bounded: at most MAX_STEPS tool calls; exceeding it fails the run (runaway protection).
- every step is checkpointed (agent_executions.checkpoint + agent_tool_calls) so a crashed run resumes safely.
- write tools never run without a recorded human decision; FINANCIAL actions need a DIFFERENT staff member with
  ai:approve; SELF_SERVICE actions need the requesting customer's own confirmation.
- write tools carry the approval's idempotency key: retries/double-clicks cannot create duplicate returns/refunds.
- the model only classifies intent (JSON, schema-validated); business decisions use deterministic API results.
"""
import json
import uuid
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from app.config import get_settings
from app.db import pool
from app.llm.prompts import get_prompt
from app.llm.providers import MockProvider, ProviderUnavailable, get_llm
from app.observability import correlation_id, log, metrics
from app.security import UserContext
from app.tools import TOOLS, ExpressClient, ToolError, run_tool

MAX_STEPS = 6
State = Literal["PLANNING", "GATHERING", "AWAITING_APPROVAL", "EXECUTING", "COMPLETED", "FAILED", "ESCALATED", "REJECTED"]


class Intent(BaseModel):
    intent: Literal["RETURN_REQUEST", "REFUND_REVIEW", "ORDER_STATUS", "UNSUPPORTED"]
    orderNumber: str | None = Field(None, pattern=r"^MS-\d{6}$")
    confidence: float = Field(ge=0, le=1)


class AgentState(BaseModel):
    goal: str
    intent: Intent | None = None
    order: dict | None = None
    eligibility: dict | None = None
    open_return: dict | None = None
    policy: list[dict] = []
    proposal: dict | None = None
    result: dict | None = None
    summary: str | None = None
    steps: int = 0
    log: list[str] = []


class AgentError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


async def _save(run_id: str, state: State, st: AgentState, error: str | None = None) -> None:
    async with pool().connection() as c:
        await c.execute("UPDATE agent_executions SET state = %s, checkpoint = %s, iterations = %s, error = %s, updated_at = now() WHERE id = %s",
                        (state, st.model_dump_json(), st.steps, error, run_id))
    metrics.inc("ai_agent_transitions_total", to=state)


async def _tool(run_id: str, st: AgentState, name: str, args: dict, ctx: UserContext, api: ExpressClient) -> dict:
    if st.steps >= MAX_STEPS:
        raise AgentError("STEP_BUDGET_EXCEEDED", f"agent exceeded {MAX_STEPS} tool calls")
    st.steps += 1
    status, result = "OK", None
    try:
        result = await run_tool(name, args, ctx, api)
        return result
    except ToolError as e:
        status, result = ("DENIED" if e.code in {"TOOL_NOT_ALLOWED", "FORBIDDEN"} else "ERROR"), {"code": e.code, "message": e.message}
        raise
    finally:
        async with pool().connection() as c:
            await c.execute("INSERT INTO agent_tool_calls(execution_id, step, tool, args, result, status) VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                            (run_id, st.steps, name, json.dumps(args), json.dumps(result, default=str), status))
        st.log.append(f"{name}: {status}")


async def classify(goal: str) -> Intent:
    prompt = get_prompt(get_settings().agent_prompt_version)
    try:
        text, _ = await get_llm().complete(prompt.render(goal=json.dumps(goal)), prompt.max_output_tokens)
        return Intent.model_validate_json(text.strip())
    except (ProviderUnavailable, ValidationError, ValueError) as e:
        # Structured output failed validation or provider is down: deterministic rules keep the workflow usable.
        log("warning", "intent classification fell back to rules", error=type(e).__name__)
        metrics.inc("ai_agent_classifier_fallback_total")
        return Intent.model_validate(MockProvider.classify(json.dumps({"task": "classify_intent", "goal": goal})))


async def start_run(ctx: UserContext, goal: str, order_number: str | None, api: ExpressClient) -> dict:
    st = AgentState(goal=goal[:500])
    async with pool().connection() as c:
        r = await (await c.execute("""INSERT INTO agent_executions(user_id, user_role, workflow, goal, state, prompt_version, correlation_id)
            VALUES (%s,%s,'return_resolution',%s,'PLANNING',%s,%s) RETURNING id""", (ctx.id, ctx.role, st.goal, get_settings().agent_prompt_version, correlation_id.get()))).fetchone()
    run_id = str(r["id"])
    await advance(run_id, st, ctx, api, order_number)
    return await get_run(run_id, ctx)


async def advance(run_id: str, st: AgentState, ctx: UserContext, api: ExpressClient, order_number: str | None = None) -> None:
    try:
        if st.intent is None:  # PLANNING
            st.intent = await classify(st.goal)
            if order_number:
                st.intent.orderNumber = order_number.upper()
            st.log.append(f"intent={st.intent.intent} order={st.intent.orderNumber} confidence={st.intent.confidence}")
            await _save(run_id, "GATHERING", st)
        it = st.intent
        if it.intent == "UNSUPPORTED" or it.confidence < 0.5:
            st.summary = "I couldn't determine a supported task. A support agent will follow up."
            return await _save(run_id, "ESCALATED", st)
        if not it.orderNumber:
            st.summary = "Please include your order number (for example MS-100012) so I can look it up."
            return await _save(run_id, "ESCALATED", st)
        if st.order is None:
            st.order = await _tool(run_id, st, "find_order", {"orderNumber": it.orderNumber}, ctx, api)
            await _save(run_id, "GATHERING", st)
        if it.intent == "ORDER_STATUS":
            ships = ", ".join(f"{s['carrier']} {s['trackingNumber']} ({s['status']})" for s in st.order["shipments"]) or "not shipped yet"
            st.summary = f"Order {st.order['orderNumber']} is {st.order['status']}. Shipments: {ships}."
            return await _save(run_id, "COMPLETED", st)
        if it.intent == "RETURN_REQUEST":
            if ctx.role != "CUSTOMER":
                st.summary = "Return requests are created by the customer; staff can review them in the returns queue."
                return await _save(run_id, "ESCALATED", st)
            if st.eligibility is None:
                st.eligibility = await _tool(run_id, st, "check_return_eligibility", {"orderId": st.order["id"]}, ctx, api)
                st.policy = (await _tool(run_id, st, "search_policies", {"query": "return window refund policy"}, ctx, api))["hits"][:2]
                await _save(run_id, "GATHERING", st)
            if not st.eligibility["eligible"]:
                st.summary = "This order isn't eligible for a return: " + "; ".join(st.eligibility["reasons"])
                return await _save(run_id, "COMPLETED", st)
            items = [{"orderItemId": ln["orderItemId"], "quantity": ln["returnableQty"]} for ln in st.eligibility["lines"] if ln["returnableQty"] > 0]
            return await _propose(run_id, st, ctx, "create_return_request", {"orderId": st.order["id"], "items": items, "reason": st.goal[:300]},
                                  "SELF_SERVICE", f"Order {st.order['orderNumber']} is within the return window (deadline {st.eligibility['deadline']}). "
                                  f"I can submit a return for {sum(i['quantity'] for i in items)} item(s). Please confirm.")
        if it.intent == "REFUND_REVIEW":
            if ctx.role not in {"SUPPORT", "ADMIN"}:
                st.summary = "Refunds are issued by our support team after a return is approved."
                return await _save(run_id, "ESCALATED", st)
            if st.open_return is None:
                try:
                    st.open_return = await _tool(run_id, st, "find_open_return", {"orderId": st.order["id"]}, ctx, api)
                except ToolError:
                    st.summary = "There is no open return for this order, so no refund can be proposed."
                    return await _save(run_id, "ESCALATED", st)
            if st.open_return["status"] not in {"APPROVED", "RECEIVED"}:
                st.summary = f"The return is {st.open_return['status']}; it must be approved before a refund."
                return await _save(run_id, "ESCALATED", st)
            return await _propose(run_id, st, ctx, "issue_return_refund", {"returnId": st.open_return["id"]}, "FINANCIAL",
                                  f"Return {st.open_return['id'][:8]} on {st.order['orderNumber']} is {st.open_return['status']}. Proposed: refund the returned items. Requires a second approver.")
    except ToolError as e:
        st.summary = "I couldn't find that order on your account." if e.code == "NOT_FOUND" else f"A required system was unavailable ({e.code}); a human will follow up."
        await _save(run_id, "ESCALATED" if e.code in {"NOT_FOUND", "FORBIDDEN", "TOOL_NOT_ALLOWED"} else "FAILED", st, e.code)
    except AgentError as e:
        st.summary = "The workflow stopped safely and was handed to a human."
        await _save(run_id, "FAILED", st, e.code)


async def _propose(run_id: str, st: AgentState, ctx: UserContext, action: str, args: dict, risk: str, rationale: str) -> None:
    TOOLS[action].input_model.model_validate(args)  # validate before persisting the proposal
    key = f"agent:{run_id}:{action}"
    async with pool().connection() as c:
        r = await (await c.execute("""INSERT INTO human_approvals(execution_id, action, proposed_args, rationale, requested_by, idempotency_key, risk_level)
            VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (idempotency_key) DO UPDATE SET rationale = EXCLUDED.rationale RETURNING id""",
            (run_id, action, json.dumps(args), rationale, ctx.id, key, risk))).fetchone()
    st.proposal = {"approvalId": str(r["id"]), "action": action, "args": args, "risk": risk, "rationale": rationale}
    st.summary = rationale
    await _save(run_id, "AWAITING_APPROVAL", st)


async def decide(run_id: str, approval_id: str, decision: str, note: str | None, ctx: UserContext, api: ExpressClient) -> dict:
    # One connection, released before anything else runs: get_run/_save/run_tool take their own. Calling them while
    # holding this one makes N concurrent repeats need 2N connections and stalls the whole pool.
    async with pool().connection() as c, c.transaction():
        run = await (await c.execute("SELECT * FROM agent_executions WHERE id = %s FOR UPDATE", (run_id,))).fetchone()
        ap = await (await c.execute("SELECT * FROM human_approvals WHERE id = %s AND execution_id = %s FOR UPDATE", (approval_id, run_id))).fetchone()
        if not run or not ap:
            raise AgentError("NOT_FOUND", "Run or approval not found", 404)
        # Who may decide is checked before the replay shortcut, which returns the run's contents.
        if ap["risk_level"] == "SELF_SERVICE" and str(ap["requested_by"]) != ctx.id:
            raise AgentError("FORBIDDEN", "Only the requesting customer can confirm this action", 403)
        if ap["risk_level"] == "FINANCIAL" and ctx.role not in {"SUPPORT", "ADMIN"}:
            raise AgentError("FORBIDDEN", "Financial actions require a support/admin approver", 403)
        replayed = ap["status"] != "PENDING"
        if not replayed:
            if ap["risk_level"] == "FINANCIAL" and str(ap["requested_by"]) == ctx.id:
                raise AgentError("FOUR_EYES_REQUIRED", "A different staff member must approve this refund", 403)
            new = "APPROVED" if decision == "APPROVE" else "REJECTED"
            await c.execute("UPDATE human_approvals SET status = %s, decided_by = %s, decided_at = now(), decision_note = %s WHERE id = %s", (new, ctx.id, note, approval_id))
            await c.execute("UPDATE agent_executions SET state = %s, updated_at = now() WHERE id = %s", ("EXECUTING" if new == "APPROVED" else "REJECTED", run_id))
    if replayed:
        return {"replayed": True, **(await get_run(run_id, ctx, check_owner=False))}  # idempotent double-click
    log("info", "agent action decision recorded", runId=run_id, action=ap["action"], decision=new, approverRole=ctx.role)
    st = AgentState.model_validate_json(json.dumps(run["checkpoint"]) if isinstance(run["checkpoint"], dict) else run["checkpoint"])
    if new == "REJECTED":
        st.summary = "The proposed action was rejected; nothing was changed."
        await _save(run_id, "REJECTED", st)
        return await get_run(run_id, ctx, check_owner=False)
    # Execute with the DECIDER's credentials: Express re-checks that this person may perform the action.
    try:
        st.result = await run_tool(ap["action"], ap["proposed_args"], ctx, api, idempotency_key=ap["idempotency_key"])
        async with pool().connection() as c:
            await c.execute("UPDATE human_approvals SET status = 'EXECUTED', result = %s WHERE id = %s", (json.dumps(st.result), approval_id))
        if ap["risk_level"] == "FINANCIAL" and st.result.get("status") != "SUCCEEDED":  # accepted, but no money confirmed yet
            st.summary = f"The refund is not complete yet ({st.result.get('status')}). Finish it on the returns and refunds page."
            await _save(run_id, "ESCALATED", st)
        else:
            st.summary = f"Done: {ap['action'].replace('_', ' ')} completed ({st.result.get('status')})."
            await _save(run_id, "COMPLETED", st)
    except ToolError as e:
        async with pool().connection() as c:
            await c.execute("UPDATE human_approvals SET status = 'FAILED', result = %s WHERE id = %s", (json.dumps({"code": e.code, "message": e.message}), approval_id))
        if ap["risk_level"] == "FINANCIAL" and e.code in {"TIMEOUT", "UPSTREAM_ERROR", "REFUND_OUTCOME_UNKNOWN"}:
            st.summary = f"The refund's outcome is not confirmed ({e.code}). Check it on the returns and refunds page before trying again."
        else:
            st.summary = f"The action failed safely ({e.code}). No partial changes were made; support has been notified."
        await _save(run_id, "FAILED", st, e.code)
    return await get_run(run_id, ctx, check_owner=False)


async def resume(run_id: str, ctx: UserContext, api: ExpressClient) -> dict:
    """Resume from the last checkpoint after a crash/timeout (only non-terminal, pre-approval states)."""
    async with pool().connection() as c:
        run = await (await c.execute("SELECT * FROM agent_executions WHERE id = %s AND user_id = %s", (run_id, ctx.id))).fetchone()
    if not run:
        raise AgentError("NOT_FOUND", "Run not found", 404)
    if run["state"] not in {"PLANNING", "GATHERING"}:
        return await get_run(run_id, ctx)
    st = AgentState.model_validate(run["checkpoint"] or {"goal": run["goal"]})
    await advance(run_id, st, ctx, api)
    return await get_run(run_id, ctx)


async def get_run(run_id: str, ctx: UserContext, check_owner: bool = True) -> dict:
    async with pool().connection() as c:
        run = await (await c.execute("SELECT * FROM agent_executions WHERE id = %s", (run_id,))).fetchone()
        if not run or (check_owner and str(run["user_id"]) != ctx.id and ctx.role not in {"SUPPORT", "ADMIN"}):
            raise AgentError("NOT_FOUND", "Run not found", 404)
        calls = await (await c.execute("SELECT step, tool, status, created_at FROM agent_tool_calls WHERE execution_id = %s ORDER BY step", (run_id,))).fetchall()
        aps = await (await c.execute("SELECT id, action, proposed_args, rationale, status, risk_level, requested_by, decided_by, decided_at FROM human_approvals WHERE execution_id = %s", (run_id,))).fetchall()
    cp = run["checkpoint"] or {}
    return {"id": run_id, "state": run["state"], "goal": run["goal"], "summary": cp.get("summary"), "intent": cp.get("intent"), "steps": run["iterations"],
            "toolCalls": calls, "approvals": aps, "promptVersion": run["prompt_version"], "correlationId": run["correlation_id"], "error": run["error"],
            "disclaimer": "Proposals are generated suggestions; nothing changes until a person approves."}


def new_idempotency_key() -> str:
    return uuid.uuid4().hex
