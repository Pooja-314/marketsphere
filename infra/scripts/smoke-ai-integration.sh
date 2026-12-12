B=http://localhost:4000/api/v1
tok() { curl -s $B/auth/login -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"Marketsphere#2026\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['accessToken'])"; }
C=$(tok customer@marketsphere.test); S1=$(tok support@marketsphere.test); S2=$(tok support2@marketsphere.test)
echo "--- assistant via Express (SSE)"; curl -sN $B/ai/assistant/chat -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -d '{"message":"How long do I have to return an item?"}' | grep -E "^event: (meta|sources|done)" | sort | uniq -c
DEL=$(psql "$DATABASE_URL" -tAc "SELECT o.order_number FROM orders o JOIN users u ON u.id=o.customer_id WHERE u.email='customer@marketsphere.test' AND o.status='DELIVERED' LIMIT 1")
echo "--- order lookup grounded in live record ($DEL)"; curl -sN $B/ai/assistant/chat -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -d "{\"message\":\"What is the status of $DEL?\"}" | grep -A1 "event: sources" | tail -1 | cut -c1-200
echo "--- agent run (customer return)"; R=$(curl -s $B/ai/agent/runs -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -d "{\"goal\":\"The item from $DEL arrived damaged, I want to return it\"}")
echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin)['data'];print(d['state'],[c['tool'] for c in d['toolCalls']],d['approvals'][0]['risk_level'])"
RID=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['id'])"); AID=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['approvals'][0]['id'])")
curl -s $B/ai/agent/runs/$RID/confirm -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -d "{\"approvalId\":\"$AID\",\"decision\":\"APPROVE\"}" | python3 -c "import sys,json;d=json.load(sys.stdin)['data'];print('after confirm:',d['state'],d['summary'])"
RET=$(psql "$DATABASE_URL" -tAc "SELECT r.id FROM returns r JOIN orders o ON o.id=r.order_id WHERE o.order_number='$DEL'")
curl -s -X PATCH $B/returns/$RET -H "Authorization: Bearer $S1" -H 'Content-Type: application/json' -d '{"action":"approve"}' > /dev/null
echo "--- agent run (support refund, four-eyes)"; R=$(curl -s $B/ai/agent/runs -H "Authorization: Bearer $S1" -H 'Content-Type: application/json' -d "{\"goal\":\"Please process the refund for $DEL\"}")
RID=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['id'])"); AID=$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['approvals'][0]['id'])")
echo -n "same approver: "; curl -s $B/ai/agent/runs/$RID/confirm -H "Authorization: Bearer $S1" -H 'Content-Type: application/json' -d "{\"approvalId\":\"$AID\",\"decision\":\"APPROVE\"}" | head -c 120; echo
echo -n "second approver: "; curl -s $B/ai/agent/runs/$RID/confirm -H "Authorization: Bearer $S2" -H 'Content-Type: application/json' -d "{\"approvalId\":\"$AID\",\"decision\":\"APPROVE\"}" | python3 -c "import sys,json;d=json.load(sys.stdin)['data'];print(d['state'],d['summary'])"
psql "$DATABASE_URL" -tAc "SELECT 'refunds for order: '||count(*)||' status '||string_agg(r.status,',') FROM refunds r JOIN orders o ON o.id=r.order_id WHERE o.order_number='$DEL'"
echo "--- recommendations via Express"; curl -s "$B/recommendations?limit=3" -H "Authorization: Bearer $C" | python3 -c "import sys,json;d=json.load(sys.stdin)['data'];print(d['strategy'],[i['title'] for i in d['items']])"
