-- The pod's resume token for the next page of an epic's stories, sent back to it with the lookup.
ALTER TABLE "assistant_lookup" ADD COLUMN "after" TEXT;
