import { pgEnum, pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";

export const sessionStatusEnum = pgEnum("session_status", [
  "recording",
  "processing",
  "done",
  "error",
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  status: sessionStatusEnum("status").default("recording").notNull(),
  transcriptId: text("transcript_id"),
  transcriptJson: text("transcript_json"),
});

export const chunks = pgTable("chunks", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  filePath: text("file_path").notNull(),
  uploadedAt: timestamp("uploaded_at").defaultNow().notNull(),
  ackedAt: timestamp("acked_at"),
});
