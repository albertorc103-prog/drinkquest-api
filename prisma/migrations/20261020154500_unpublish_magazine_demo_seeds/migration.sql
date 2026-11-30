-- Despublicar editoriales de demo insertadas sin bar_id (Penicillin, Espresso Martini, etc.).
UPDATE "magazine_editorials"
SET
  "published" = false,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "bar_id" IS NULL
  AND "deleted_at" IS NULL
  AND "published" = true;
