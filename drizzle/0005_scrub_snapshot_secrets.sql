-- INTERNET_GET returns the stored PPPoE password in clear text; snapshots of it
-- must not keep it. New rows are scrubbed in snapshotsRepo.insert; this removes
-- the password from rows saved before that.
UPDATE `snapshots`
SET `json` = json_remove(`json`, '$.ipv4.user_info.password', '$.ipv6.user_info.password')
WHERE json_valid(`json`)
  AND (json_type(`json`, '$.ipv4.user_info.password') IS NOT NULL
    OR json_type(`json`, '$.ipv6.user_info.password') IS NOT NULL);
