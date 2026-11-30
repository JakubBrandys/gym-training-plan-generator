---
change_id: log-rejected-tokens
title: Log rejected tokens instead of silent 401 (PL-1)
status: impl_reviewed
created: 2026-11-30
updated: 2026-11-30
archived_at: null
---

## Notes

znalezisko PL-1 z raportu context/audits/observability/2026-11-23_plan-generation.md. Odrzucony token (zły issuer, brak klucza) zwraca 401 bez żadnego logu.
