-- The shelf, Home and every cover look up a Work's tracks and listings. Rebuilding source_tracks (0020) dropped
-- the index its old UNIQUE constraint provided, so each lookup read the whole table.
CREATE INDEX IF NOT EXISTS idx_source_tracks_work ON source_tracks (work_id);
CREATE INDEX IF NOT EXISTS idx_source_listings_work ON source_listings (work_id);
