-- Pre-filter exclusions are valid only under the rule that produced them.
ALTER TABLE ip_resolution_cache
  ADD COLUMN exclusion_reason text,
  ADD COLUMN prefilter_veto_rule text,
  ADD CONSTRAINT cache_prefilter_metadata_check CHECK (
    (exclusion_reason IS NULL AND prefilter_veto_rule IS NULL)
    OR (status = 'excluded' AND exclusion_reason IS NOT NULL
        AND exclusion_reason = 'prefilter_vetoed'
        AND prefilter_veto_rule IS NOT NULL AND prefilter_veto_rule IN ('any', 'both'))
  );
