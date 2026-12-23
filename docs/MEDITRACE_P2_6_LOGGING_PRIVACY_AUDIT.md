# MediTrace P2-6 Logging Privacy Audit

## Scope
Audit of sensitive healthcare data exposure through application logging.

## Findings
- `server.js` request_failed and unhandled exception handlers logged full stack traces (could include submitted values).
- `ai-service/services/document_intelligence.py` logged full exception (`exc`) which may include document text.
- `ai-service/gemini/client.py` logged exception text (truncated) for Gemini failures.
- `ai-service/services/voice_cli.py` printed `str(e)` for structuring failures.
- No centralized allowlist-based redaction; arbitrary fields could be logged via logLine.

## Remediations applied
- `logLine` now allowlists fields and drops objects/arrays by default.
- `error` values sanitized to short generic text.
- Request/unhandled exception handlers no longer log stacks; only error name.
- Python logging reduced to exception type names.
- Voice CLI prints exception type name only.

## Permitted operational metadata
Request correlation ID, timestamp, route, status, duration, IP, service, model, error category.

## Never logged
Transcripts, structured medical data, Gemini prompts/responses, document contents, tokens, credentials, CSRF tokens, authorization headers, SQL parameters.

## Historical log exposure
Existing log files are not erased by this change. Rotate and purge historical logs according to retention policy before production deployment.

## Remaining limitations
No automated log capture test yet; sentinel-string test added separately.