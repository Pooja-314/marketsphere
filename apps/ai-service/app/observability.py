"""Structured JSON logs + dependency-free Prometheus metrics. Prompt/response text is never logged."""
import json
import logging
import sys
import threading
import time
from collections import defaultdict
from contextvars import ContextVar

correlation_id: ContextVar[str] = ContextVar("correlation_id", default="-")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created)), "level": record.levelname.lower(),
                   "service": "ai-service", "msg": record.getMessage(), "correlationId": correlation_id.get()}
        payload.update(getattr(record, "extra_fields", {}))
        return json.dumps(payload, default=str)


def get_logger(name: str = "ai") -> logging.Logger:
    log = logging.getLogger(name)
    if not log.handlers:
        h = logging.StreamHandler(sys.stdout)
        h.setFormatter(JsonFormatter())
        log.addHandler(h)
        log.setLevel(logging.INFO)
        log.propagate = False
    return log


def log(level: str, msg: str, **fields) -> None:
    get_logger().log(getattr(logging, level.upper()), msg, extra={"extra_fields": fields})


class Metrics:
    BUCKETS = (0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.counters: dict[tuple, float] = defaultdict(float)
        self.hist: dict[tuple, list] = {}

    @staticmethod
    def _key(name: str, labels: dict) -> tuple:
        return (name, tuple(sorted((k, str(v)) for k, v in labels.items())))

    def inc(self, name: str, value: float = 1, **labels) -> None:
        with self._lock:
            self.counters[self._key(name, labels)] += value

    def observe(self, name: str, seconds: float, **labels) -> None:
        with self._lock:
            k = self._key(name, labels)
            h = self.hist.setdefault(k, [[0] * len(self.BUCKETS), 0.0, 0])
            for i, b in enumerate(self.BUCKETS):
                if seconds <= b:
                    h[0][i] += 1
            h[1] += seconds
            h[2] += 1

    def render(self) -> str:
        def lbl(items, extra=()):
            parts = [f'{k}="{v}"' for k, v in (*items, *extra)]
            return "{" + ",".join(parts) + "}" if parts else ""
        lines = [f"{n}{lbl(items)} {v}" for (n, items), v in self.counters.items()]
        for (n, items), (counts, total, count) in self.hist.items():
            lines += [f"{n}_bucket{lbl(items, (('le', b),))} {c}" for b, c in zip(self.BUCKETS, counts, strict=True)]
            lines += [f"{n}_bucket{lbl(items, (('le', '+Inf'),))} {count}", f"{n}_sum{lbl(items)} {total}", f"{n}_count{lbl(items)} {count}"]
        return "\n".join(lines) + "\n"


metrics = Metrics()
