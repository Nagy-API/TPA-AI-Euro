# ADR 0010 — Bound Core reply composition to approved clauses

**Status:** Local synthetic evaluation.

## Decision

Run Core routing, authorization and reads before the optional composer. Give the provider only the locale, focus and approved block and wording identifiers. The application validates the entire plan and renders the exact approved text for the authorized facts. It rechecks the session before delivery and uses the deterministic reply when a valid session encounters a composition failure.

Evaluate composition separately through the existing model port and mocked direct transports. Leave interpretation-only smoke approvals and commercial workload registration unchanged. Existing channel startup and production configuration continue to select their current behavior.

## Trade-offs

Curated bilingual variants and focus-aware ordering are measurable without exposing Core facts in provider requests. The language range is bounded by the approved variants. Optional composition adds one request and bounded delay where it has a choice to make. [Design and integration runbook](../care-plus-response-composition.md)
