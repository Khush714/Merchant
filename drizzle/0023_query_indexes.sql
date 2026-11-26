CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "reconciliation_runs_business_started_idx" ON "reconciliation_runs" USING btree ("business_id","started_at");--> statement-breakpoint
CREATE INDEX "payout_allocations_settlement_idx" ON "payout_allocations" USING btree ("settlement_id");
