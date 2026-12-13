-- Nora — limita zilnica per-utilizator pentru Ask Nora si analiza foto a farfuriei.
-- Ruleaza o singura data in Supabase -> SQL Editor.

create table if not exists ai_usage_daily (
  user_id     uuid not null references auth.users(id) on delete cascade,
  feature     text not null check (feature in ('ask_nora', 'plate_photo')),
  usage_date  date not null,
  count       integer not null default 0,
  updated_at  timestamptz default now(),
  primary key (user_id, feature, usage_date)
);
alter table ai_usage_daily enable row level security;

-- Userul isi poate vedea doar propriul uzaj. Scrierea se face exclusiv din /api/chat
-- (service role, bypasses RLS) — fara politici de insert/update pentru anon/authenticated,
-- acelasi pattern ca oura_daily_data.
create policy "ai_usage_daily_select_own" on ai_usage_daily
  for select using (auth.uid() = user_id);
