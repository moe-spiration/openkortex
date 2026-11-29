-- Tasks board with own columns (plan 2026-11-25, decision 2, phase 4). Additive only, schema kortex only.
--
-- 1. user_settings.task_columns: the user's own board columns, an array of { id, kind, label? } with kind
--    open | today | done | custom (packages/db/src/task-board.ts). NULL = the defaults Open, Today, Done.
-- 2. action_items.column_id: the own column a task was put in. NULL = placed by its state and due date,
--    exactly like the four fixed columns before (done → Done, due today or overdue → Today, else Open;
--    "In Arbeit" is the agent lane now). Nothing is moved by this migration, so no task is lost.
-- Code reads both tolerantly: without this migration the board keeps the default columns and places
-- every task by state and due date.

alter table kortex.user_settings
  add column if not exists task_columns jsonb;

alter table kortex.user_settings
  drop constraint if exists user_settings_task_columns_check;
alter table kortex.user_settings
  add constraint user_settings_task_columns_check check (
    task_columns is null or (jsonb_typeof(task_columns) = 'array' and jsonb_array_length(task_columns) between 2 and 12)
  );

comment on column kortex.user_settings.task_columns is
  'Own columns of the tasks board: [{ id, kind: open|today|done|custom, label? }]. NULL = Open, Today, Done.';

alter table kortex.action_items
  add column if not exists column_id text;

alter table kortex.action_items
  drop constraint if exists action_items_column_id_check;
alter table kortex.action_items
  add constraint action_items_column_id_check check (column_id is null or column_id ~ '^[a-z0-9_-]{1,40}$');

comment on column kortex.action_items.column_id is
  'Own board column (user_settings.task_columns[].id) the user put the task in; NULL = placed by state and due date.';

notify pgrst, 'reload schema';
