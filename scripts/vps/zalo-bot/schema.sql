-- Bot Zalo chạy trên VPS: app ghi tin cần gửi vào zalo_outbox, bot đọc và gửi; bot ghi trạng thái + mã QR vào zalo_bot_state.
-- Chỉ service role đọc/ghi (bật RLS, không có policy).
create table if not exists public.zalo_outbox (
  id bigserial primary key, phone text not null, message text not null,
  status text not null default 'pending', error text,
  created_at timestamptz not null default now(), sent_at timestamptz
);
create index if not exists zalo_outbox_pending on public.zalo_outbox (id) where status = 'pending';
create table if not exists public.zalo_bot_state (
  id int primary key default 1, status text, qr text, logged_in boolean not null default false,
  account text, updated_at timestamptz not null default now()
);
-- Tệp đính kèm: mảng [{"url":"https://…","name":"…"}] (ảnh JPG/PNG hoặc PDF).
alter table public.zalo_outbox add column if not exists files jsonb;
alter table public.zalo_outbox enable row level security;
alter table public.zalo_bot_state enable row level security;
grant all on public.zalo_outbox, public.zalo_bot_state to service_role;
grant usage, select on sequence public.zalo_outbox_id_seq to service_role;
notify pgrst, 'reload schema';
