-- Jev's answer to which agent inputs a Coworker can work out itself, kept
-- forever per input schema so each schema is judged once. A new table with
-- no foreign key, so it takes no lock on an existing table.
CREATE TABLE "agent_input_inference" (
    "schemaHash" VARCHAR(64) NOT NULL,
    "inferableInputIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_input_inference_pkey" PRIMARY KEY ("schemaHash")
);
