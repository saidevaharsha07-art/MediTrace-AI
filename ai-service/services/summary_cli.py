"""CLI entry point used by the Bun backend to generate healthcare summaries.

Reads PATIENT_ID and MEDITRACE_COOKIE from the environment, calls the
existing MediTrace REST API as the signed-in user, and prints one JSON
object to stdout. No clinical content is written to logs.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

# Ensure ai-service root is importable when run as a module.
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from auth.bun_client import BunClient  # noqa: E402
from gemini.client import GeminiClient  # noqa: E402
from services.healthcare_summary import generate_healthcare_summary  # noqa: E402


def main() -> int:
    try:
        patient_id = int(os.environ["PATIENT_ID"])
    except (KeyError, ValueError):
        print(json.dumps({"error": "Invalid patient id."}))
        return 0

    base_url = os.environ.get("MEDITRACE_BASE_URL", "http://127.0.0.1:3000")
    cookie = os.environ.get("MEDITRACE_COOKIE", "")
    csrf = os.environ.get("MEDITRACE_CSRF", "")

    client = BunClient(base_url)
    for part in cookie.split(";"):
        part = part.strip()
        if "=" in part:
            name, value = part.split("=", 1)
            client.session.cookies.set(name.strip(), value.strip())
    if csrf:
        client._csrf = csrf

    gemini = GeminiClient()
    try:
        result = generate_healthcare_summary(gemini, client, patient_id, None)
    except Exception as exc:  # noqa: BLE001
        result = {"error": str(exc)}
    print(json.dumps(result, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())