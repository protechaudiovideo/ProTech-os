-- Only the original system-created public channels. Archive in place so old
-- links, uploads, read positions and replies continue to resolve for members.
UPDATE core.chat_rooms SET archived = true
WHERE kind = 'channel' AND NOT private AND created_by IS NULL
  AND name IN ('photos', 'inventory', 'deliveries', 'video-ideas');
--> statement-breakpoint
-- Keep each conversation's ID. Do not take over a manually named channel.
WITH titles(old_name, new_name) AS (
  VALUES ('general','General'), ('announcements','Announcements'),
         ('weekly-meeting','Weekly Meeting'), ('apps-ideas-dev','App Ideas')
)
UPDATE core.chat_rooms r SET name=t.new_name FROM titles t
WHERE r.kind='channel' AND NOT r.private AND r.created_by IS NULL
  AND r.name=t.old_name AND NOT EXISTS (
    SELECT 1 FROM core.chat_rooms other
    WHERE other.kind='channel' AND NOT other.private AND NOT other.archived
      AND other.id<>r.id AND lower(other.name)=lower(t.new_name)
  );
