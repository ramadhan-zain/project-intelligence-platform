-- Incremental and scheduled sync (T-053, FR-3.16, FR-3.8, OQ-139): a third run kind.
ALTER TABLE "sync_runs" DROP CONSTRAINT "sync_runs_kind_check";--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_kind_check" CHECK (kind in ('initial', 'full', 'incremental'));