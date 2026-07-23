"""Podcast Studio backend service.

This service backs a Microsoft 365 Copilot Studio Agent via a custom connector.
It exposes a small set of HTTP endpoints:

- POST /extract     — safe PDF/PPTX text extraction (untrusted-data handling)
- POST /synthesize   — SSML-safe chunked two-voice (zh-CN) Azure AI Speech synthesis
- GET  /jobs/{id}    — async job status
- GET  /healthz      — liveness probe
- GET  /ready        — readiness probe
"""
