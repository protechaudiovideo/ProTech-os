-- Mailbox-private display metadata. Do not store the message body or address.
ALTER TABLE protrack.mail_intake ADD COLUMN item_title text, ADD COLUMN is_return boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- The two store reviews retained during the Dec 17 cleanup predate title extraction.
UPDATE protrack.mail_intake SET item_title = CASE encode(sha256(convert_to(order_ref,'UTF8')),'hex')
  WHEN '86ffe73a4f0f0819165e962ff1a4a431bfa21e8b5d3d5e1cd55622fe392fb84f' THEN 'SuperLink Gateway'
  WHEN 'b46dc42d619029ad63a5e8fa1c5e52da7e807beadf37417c7669f2fa32475fd2' THEN 'Camera G6 Pro Turret (Black)'
END WHERE source='UniFi' AND state='portal' AND item_title IS NULL;
--> statement-breakpoint
-- Acknowledge only the three condition/parcel pairs seen in that review.
-- New conditions and subsequent tracking activity can raise fresh alerts.
ALTER TABLE protrack.packages ADD COLUMN acknowledged_issue text, ADD COLUMN acknowledged_at timestamptz;
--> statement-breakpoint
UPDATE protrack.packages p SET acknowledged_issue = a.reason, acknowledged_at = '2026-12-17T05:00:00Z'
FROM (VALUES
 ('2ba666695557151c44bcc7d0e43f815a0af332b19d7c123ff07378cf826ad5dc', 'Waiting for shipment confirmation'),
 ('53c0b6b61c900ddcdaee1088eb7e933f06fcb0c326327b8dd348c47ad66a77e7', 'Waiting for shipment confirmation'),
 ('2d1cb724883d28de1c4cb2983b33b8564207acded1c3e093c4132098c2f6cc24', 'No recent tracking event')
) a(key,reason)
WHERE encode(sha256(convert_to(p.tracking_number,'UTF8')),'hex')=a.key AND p.created_at < '2026-12-17T05:00:00Z';
