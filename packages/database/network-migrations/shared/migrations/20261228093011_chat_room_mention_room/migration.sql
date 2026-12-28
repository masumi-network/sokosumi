SET lock_timeout = '5s';

-- Every statement can run again: a lock timeout leaves the earlier ones applied.

-- A message stays in its Room, so the Room copied to a mention below cannot go
-- stale. No writer moves a message.
CREATE OR REPLACE FUNCTION chat_room_message_keep_room()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'chat_room_message % cannot move to another room', OLD.id
    USING ERRCODE = 'integrity_constraint_violation';
END;
$function$;

CREATE OR REPLACE TRIGGER chat_room_message_keep_room BEFORE UPDATE OF "roomId" ON "chat_room_message" FOR EACH ROW WHEN (OLD."roomId" IS DISTINCT FROM NEW."roomId") EXECUTE FUNCTION chat_room_message_keep_room();

-- The Room of the answer, or of the asking message until there is an answer.
-- The trigger sets it for every writer, the previous Core release included, so
-- a mention written during the deploy cannot miss it. Nullable: the next
-- migration fills the older rows.
ALTER TABLE "chat_room_mention" ADD COLUMN IF NOT EXISTS "roomId" UUID;

CREATE OR REPLACE FUNCTION chat_room_mention_set_room()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  SELECT message."roomId" INTO NEW."roomId"
  FROM shared."chat_room_message" message
  WHERE message.id = COALESCE(NEW."responseMessageId", NEW."messageId");
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE TRIGGER chat_room_mention_set_room BEFORE INSERT OR UPDATE OF "messageId", "responseMessageId" ON "chat_room_mention" FOR EACH ROW EXECUTE FUNCTION chat_room_mention_set_room();

RESET lock_timeout;
