-- 0017: unconfirmed waterfall observations share the immutable feed, not
-- confirmed activity accounting or the confirmed idempotency namespace.
ALTER TABLE company_observations ADD COLUMN confidence text;
ALTER TABLE company_observations DROP CONSTRAINT company_observations_source_check;
ALTER TABLE company_observations ADD CONSTRAINT company_observations_method_confidence_check
  CHECK ((source IN ('cache', 'provider') AND confidence IS NULL)
      OR (source = 'waterfall' AND confidence IS NOT NULL AND confidence IN ('high', 'medium')));

-- The same entrance may legitimately produce a candidate and a later
-- qualification. Cache and provider still share one confirmed namespace.
ALTER TABLE company_observations DROP CONSTRAINT company_observations_ref_unique;
CREATE UNIQUE INDEX company_observations_confirmed_ref_unique
  ON company_observations (installation_id, website_id, observation_ref)
  WHERE source IN ('cache', 'provider');
CREATE UNIQUE INDEX company_observations_candidate_ref_unique
  ON company_observations (installation_id, website_id, observation_ref)
  WHERE source = 'waterfall';

-- Durable candidate replay protection, retained on the same terms as the
-- existing confirmed reference records and cascaded on company erasure.
CREATE TABLE waterfall_candidate_refs (
  installation_id text NOT NULL,
  website_id text NOT NULL,
  observation_ref text NOT NULL CHECK (observation_ref ~ '^[A-Za-z0-9_-]{1,64}$'),
  company_id bigint NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (installation_id, website_id, observation_ref)
);
CREATE INDEX waterfall_candidate_refs_company_idx ON waterfall_candidate_refs (company_id);

-- Confidence is served by the feed and must never be edited in place.
CREATE TRIGGER company_observations_confidence_immutable
  BEFORE UPDATE OF confidence ON company_observations
  FOR EACH ROW WHEN (OLD.confidence IS DISTINCT FROM NEW.confidence)
  EXECUTE FUNCTION feed_reject_mutation();
