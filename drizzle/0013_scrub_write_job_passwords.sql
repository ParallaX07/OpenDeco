-- WIRELESS_SET jobs saved before passwords were kept off the row still hold the Wi-Fi
-- passwords in clear. New rows never do (gate/snapshotSecrets.ts stripPasswords). Only finished
-- jobs: an unfinished one, or one still waiting for Keep or Revert, is left as it is.
UPDATE `write_jobs`
SET `request_json` = json_remove(`request_json`,
    '$.params.band2_4.host.password', '$.params.band2_4.guest.password', '$.params.band2_4.iot.password', '$.params.band5_1.host.password', '$.params.band5_1.guest.password', '$.params.band5_1.iot.password')
WHERE `name` = 'WIRELESS_SET'
  AND `state` IN ('done', 'restored', 'failed')
  AND coalesce(`rollback_state`, '') <> 'pending'
  AND json_valid(`request_json`);
--> statement-breakpoint
UPDATE `write_jobs`
SET `lead_json` = json_remove(`lead_json`,
    '$[0].params.band2_4.host.password', '$[0].params.band2_4.guest.password', '$[0].params.band2_4.iot.password', '$[0].params.band5_1.host.password', '$[0].params.band5_1.guest.password', '$[0].params.band5_1.iot.password',
    '$[1].params.band2_4.host.password', '$[1].params.band2_4.guest.password', '$[1].params.band2_4.iot.password', '$[1].params.band5_1.host.password', '$[1].params.band5_1.guest.password', '$[1].params.band5_1.iot.password')
WHERE `name` = 'WIRELESS_SET'
  AND `state` IN ('done', 'restored', 'failed')
  AND coalesce(`rollback_state`, '') <> 'pending'
  AND json_valid(`lead_json`);
--> statement-breakpoint
UPDATE `write_jobs`
SET `expected_json` = json_remove(`expected_json`,
    '$."band2_4.host.password"', '$."band2_4.guest.password"', '$."band2_4.iot.password"', '$."band5_1.host.password"', '$."band5_1.guest.password"', '$."band5_1.iot.password"')
WHERE `name` = 'WIRELESS_SET'
  AND `state` IN ('done', 'restored', 'failed')
  AND coalesce(`rollback_state`, '') <> 'pending'
  AND json_valid(`expected_json`);
--> statement-breakpoint
UPDATE `write_jobs`
SET `restore_json` = json_remove(`restore_json`,
    '$.body.params.band2_4.host.password', '$.body.params.band2_4.guest.password', '$.body.params.band2_4.iot.password', '$.body.params.band5_1.host.password', '$.body.params.band5_1.guest.password', '$.body.params.band5_1.iot.password',
    '$.lead[0].params.band2_4.host.password', '$.lead[0].params.band2_4.guest.password', '$.lead[0].params.band2_4.iot.password', '$.lead[0].params.band5_1.host.password', '$.lead[0].params.band5_1.guest.password', '$.lead[0].params.band5_1.iot.password',
    '$.lead[1].params.band2_4.host.password', '$.lead[1].params.band2_4.guest.password', '$.lead[1].params.band2_4.iot.password', '$.lead[1].params.band5_1.host.password', '$.lead[1].params.band5_1.guest.password', '$.lead[1].params.band5_1.iot.password')
WHERE `name` = 'WIRELESS_SET'
  AND `state` IN ('done', 'restored', 'failed')
  AND coalesce(`rollback_state`, '') <> 'pending'
  AND json_valid(`restore_json`);
