-- Bản gọn thi công: mọi thứ gắn vào HẠNG MỤC (construction_tasks).
-- Thêm cột task_id (không bắt buộc) để chi phí, nhật ký, nghiệm thu trỏ thẳng vào hạng mục.
-- App vẫn chạy khi CHƯA chạy file này: khi đó khớp theo tên hạng mục (work_item / tên phiếu).
-- Chạy 1 lần trong Supabase → SQL Editor. Chạy lại cũng an toàn (IF NOT EXISTS).

alter table public.construction_expenses
  add column if not exists task_id uuid references public.construction_tasks(id) on delete set null;
create index if not exists idx_construction_expenses_task on public.construction_expenses(task_id);

alter table public.daily_logs
  add column if not exists task_id uuid references public.construction_tasks(id) on delete set null;
create index if not exists idx_daily_logs_task on public.daily_logs(task_id);

alter table public.construction_acceptances
  add column if not exists task_id uuid references public.construction_tasks(id) on delete set null;
create index if not exists idx_construction_acceptances_task on public.construction_acceptances(task_id);

-- Lỗi của hạng mục nằm sẵn trong construction_tasks.issues (jsonb) — không cần bảng mới.
-- Mỗi lỗi: { id, title, description, status: OPEN|FIXING|RESOLVED, severity: LOW|MEDIUM|HIGH,
--            photoBefore, photoAfter, createdAt, dueDate?, team?, cause? }

-- Thêm / sửa 1 lỗi NGUYÊN KHỐI trong DB — 2 người cùng ghi vào 1 hạng mục không làm mất lỗi của nhau.
-- App gọi qua supabase.rpc(...); chưa chạy file này thì app tự dùng cách đọc-gộp-ghi (gần đúng).
create or replace function public.dqh_append_issue(p_task_id uuid, p_issue jsonb)
returns void language sql security invoker as $$
  update public.construction_tasks
     set issues = jsonb_build_array(p_issue) || coalesce(
           (select jsonb_agg(e) from jsonb_array_elements(coalesce(issues, '[]'::jsonb)) e where e->>'id' is distinct from p_issue->>'id'),
           '[]'::jsonb)
   where id = p_task_id;
$$;

create or replace function public.dqh_patch_issue(p_task_id uuid, p_issue_id text, p_patch jsonb)
returns boolean language plpgsql security invoker as $$
declare found boolean;
begin
  select exists (select 1 from public.construction_tasks t, jsonb_array_elements(coalesce(t.issues, '[]'::jsonb)) e
                  where t.id = p_task_id and e->>'id' = p_issue_id) into found;
  if not found then return false; end if;
  update public.construction_tasks
     set issues = (select jsonb_agg(case when e->>'id' = p_issue_id then e || p_patch else e end order by ord)
                     from jsonb_array_elements(issues) with ordinality as x(e, ord))
   where id = p_task_id;
  return true;
end $$;

grant execute on function public.dqh_append_issue(uuid, jsonb) to authenticated;
grant execute on function public.dqh_patch_issue(uuid, text, jsonb) to authenticated;

-- Kiểm tra sau khi chạy:
select table_name, column_name from information_schema.columns
 where table_schema = 'public' and column_name = 'task_id'
   and table_name in ('construction_expenses', 'daily_logs', 'construction_acceptances');
