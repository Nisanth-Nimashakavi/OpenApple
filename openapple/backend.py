"""Private JSON-lines backend for Electron. stdout is protocol-only."""

import io
import json
import sys

from openapple.engine import OpenAppleEngine
from openapple.varieties import list_varieties, suggest_variety


def run() -> None:
    # Electron speaks UTF-8; Windows would otherwise decode this pipe with the ANSI code page.
    for stream in (sys.stdin, sys.stdout):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    engine = OpenAppleEngine()
    for line in sys.stdin:
        envelope = {}
        result: object
        try:
            if len(line) > 32768:
                raise ValueError("Message too large")
            envelope = json.loads(line)
            operation = envelope["operation"]
            arguments = envelope.get("arguments", {})
            if operation == "health":
                result = {"application": "openapple", "protocol": 1}
            elif operation == "snapshot":
                result = engine.state
            elif operation == "varieties":
                result = [{"name": v.name, "emoji": v.emoji, "tag": v.tag} for v in list_varieties()]
            elif operation == "suggest":
                result = suggest_variety(str(arguments["work"]))
            elif operation in {
                "choice",
                "choose",
                "create",
                "get",
                "decide",
                "pending",
                "delivery",
                "assign",
            }:
                result = getattr(engine, operation)(**arguments)
            else:
                raise ValueError("Unknown operation")
            response = {"id": envelope["id"], "result": result}
        except Exception as exc:
            response = {"id": envelope.get("id") if isinstance(envelope, dict) else None, "error": str(exc)}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    run()
