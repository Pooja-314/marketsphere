# Demonstration script

Record the running application, not slides. Target length: 6 minutes. Use only the synthetic demo data, and keep `.env` files, keys and other browser tabs off screen.

## Set up

```bash
docker compose up -d --build
cd apps/ai-service && pytest -q tests/test_agent_mcp.py
```

## Scenes

| # | Show | Say |
|---:|---|---|
| 1 | Buy a product as a customer | Stock, payment and order change together. |
| 2 | Ask the assistant about returns | It answers with sources. |
| 3 | Start a return and approve it, then press approve again | The second click replays the result. Nothing is written twice. |
| 4 | Run the test `test_repeated_approvals_beyond_pool_size…` | Thirty approvals at once on a pool of ten connections: one return, no waiting. |
| 5 | A refund as support, then as a second support user | The person who asks cannot be the person who approves. |
| 6 | The live evaluation report next to the mock report | The mock score tests the pipeline. The live score tests the model. |

## Before you publish

- Every number you say must be on screen or in a committed report.
- Say which parts are simulated; the list is in the README.
- Upload to YouTube, then put the link in the README next to "Demonstration video".
