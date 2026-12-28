SET lock_timeout = '5s';

-- The Room of the answer, or of the asking message until there is an answer.
-- The trigger sets it for every writer, the previous Core release included, so
-- a mention written during the deploy cannot miss it. Nullable: the next
-- migration fills the older rows.
ALTER TABLE "chat_room_mention" ADD COLUMN "roomId" UUID;

CREATE FUNCTION chat_room_mention_set_room()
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

CREATE TRIGGER chat_room_mention_set_room BEFORE INSERT OR UPDATE OF "messageId", "responseMessageId" ON "chat_room_mention" FOR EACH ROW EXECUTE FUNCTION chat_room_mention_set_room();

RESET lock_timeout;
