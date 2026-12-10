-- Query-path indexes. Matches drizzle/0023_query_indexes.sql.
CREATE INDEX IF NOT EXISTS order_items_order_idx ON public.order_items (order_id);
CREATE INDEX IF NOT EXISTS reconciliation_runs_business_started_idx ON public.reconciliation_runs (business_id, started_at);
CREATE INDEX IF NOT EXISTS payout_allocations_settlement_idx ON public.payout_allocations (settlement_id);
