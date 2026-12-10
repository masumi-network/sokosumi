import { randomUUID } from "node:crypto";
import { sqlTableLayoutFromEnv } from "@sokosumi/database/sql-tables";
import { describe, expect, it } from "vitest";

import { rolledBack } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const layout = sqlTableLayoutFromEnv(process.env);
const TABLES = [
  "soko_bot_turn",
  "soko_bot_delegation",
  "soko_bot_schedule",
  "chat_room_mention",
] as const;

describe.skipIf(!enabled)("Preprod generation columns", () => {
  it("exposes nullable default-free columns and enforces chat_room_mention_network_check", async () => {
    await rolledBack(async (tx) => {
      const columns = await tx.$queryRaw<
        {
          table: string;
          column: string;
          type: string;
          nullable: string;
          default: string | null;
        }[]
      >`
        SELECT table_name AS table, column_name AS column, data_type AS type,
          is_nullable AS nullable, column_default AS default
        FROM information_schema.columns
        WHERE table_schema = ANY(${[layout.shared, layout.mainnet]})
          AND table_name = ANY(${[...TABLES]})
          AND column_name IN ('preprodGeneration', 'network')
        ORDER BY table_name, column_name`;
      const column = (table: string, name: string, type: string) => ({
        table,
        column: name,
        type,
        nullable: "YES",
        default: null,
      });
      expect(columns).toEqual([
        column("chat_room_mention", "network", "text"),
        column("chat_room_mention", "preprodGeneration", "integer"),
        column("soko_bot_delegation", "network", "text"),
        column("soko_bot_delegation", "preprodGeneration", "integer"),
        column("soko_bot_schedule", "network", "text"),
        column("soko_bot_schedule", "preprodGeneration", "integer"),
        column("soko_bot_turn", "network", "text"),
        column("soko_bot_turn", "preprodGeneration", "integer"),
      ]);

      const validated = await tx.$queryRaw<{ convalidated: boolean }[]>`
        SELECT convalidated FROM pg_constraint
        WHERE contype = 'c'
          AND conrelid = (
            SELECT c.oid FROM pg_class c
            WHERE c.relname = 'chat_room_mention'
              AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = ${layout.shared}))
          AND conname = 'chat_room_mention_network_check'`;
      expect(validated).toEqual([{ convalidated: true }]);

      const userId = randomUUID();
      await tx.user.create({
        data: {
          id: userId,
          name: "Mention owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        select: { id: true },
      });
      const { id: workspaceId } = await tx.workspace.create({
        data: { userId },
        select: { id: true },
      });
      const { id: sokoBotId } = await tx.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      });
      const { id: roomId } = await tx.chatRoom.create({
        data: {
          name: "Mention room",
          kind: "direct",
          directKey: `mention:${userId}`,
          createdByUserId: userId,
        },
        select: { id: true },
      });
      const { id: messageId } = await tx.chatRoomMessage.create({
        data: { roomId, senderUserId: userId, content: "@bot hello" },
        select: { id: true },
      });

      const preprod = await tx.chatRoomMention.create({
        data: {
          messageId,
          sokoBotId,
          network: "preprod",
          preprodGeneration: 2,
        },
        select: { id: true, network: true, preprodGeneration: true },
      });
      expect(preprod).toMatchObject({
        network: "preprod",
        preprodGeneration: 2,
      });

      await tx.$executeRawUnsafe("SAVEPOINT invalid_network");
      await expect(
        tx.chatRoomMention.update({
          where: { id: preprod.id },
          data: { network: "testnet" },
        }),
      ).rejects.toThrow("chat_room_mention_network_check");
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invalid_network");
    });
  });
});
