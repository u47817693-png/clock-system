-- 補打卡申請：只新增資料表與 RPC，不修改既有 clock_* 資料表或既有 RPC。
-- 請在 Supabase SQL Editor 整份執行。可重複執行。
-- 執行身分需能建立資料表與函式（SQL Editor 預設即可）。

begin;
set local lock_timeout = '5s';

do $$
declare
  emp_type text;
  site_type text;
  rec_type text;
begin
  select format_type(a.atttypid, a.atttypmod) into emp_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'clock_employees' and a.attname = 'id' and a.attnum > 0;
  select format_type(a.atttypid, a.atttypmod) into site_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'clock_sites' and a.attname = 'id' and a.attnum > 0;
  select format_type(a.atttypid, a.atttypmod) into rec_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'clock_records' and a.attname = 'id' and a.attnum > 0;

  if emp_type is null or site_type is null or rec_type is null then
    raise exception '找不到既有的 clock_employees / clock_sites / clock_records，請確認這是原本的打卡資料庫';
  end if;

  if to_regclass('public.clock_correction_requests') is null then
    execute format($sql$
      create table public.clock_correction_requests (
        id bigserial primary key,
        employee_id %s not null references public.clock_employees(id),
        site_id %s not null references public.clock_sites(id),
        work_date date not null,
        punch_type text not null check (punch_type in ('in', 'out', 'break_out', 'break_back')),
        punch_time time not null,
        reason text not null check (char_length(btrim(reason)) between 2 and 200),
        status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
        admin_note text,
        record_id %s references public.clock_records(id),
        created_at timestamptz not null default now(),
        decided_at timestamptz
      )
    $sql$, emp_type, site_type, rec_type);
  end if;
end $$;

create unique index if not exists clock_correction_requests_pending_uidx
  on public.clock_correction_requests (employee_id, work_date, punch_type)
  where status = 'pending';

create index if not exists clock_correction_requests_site_status_idx
  on public.clock_correction_requests (site_id, status, created_at desc);

create index if not exists clock_correction_requests_employee_idx
  on public.clock_correction_requests (employee_id, created_at desc);
create index if not exists clock_correction_requests_record_idx
  on public.clock_correction_requests (record_id);

alter table public.clock_correction_requests enable row level security;
revoke all on table public.clock_correction_requests from public, anon, authenticated;
revoke all on sequence public.clock_correction_requests_id_seq from public, anon, authenticated;

-- 內部工具：不開放給前端直接呼叫。驗證與鎖定沿用 clock_punch 的 clock_private 函式。
create or replace function public.clock_correction_fail(p_message text, p_hint text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_hint is null then
    raise exception '%', p_message using errcode = 'P0001';
  end if;
  raise exception '%', p_message using errcode = 'P0001', hint = p_hint;
end;
$$;

create or replace function public.clock_correction_now()
returns timestamp
language sql
stable
set search_path = ''
as $$
  select timezone('Asia/Taipei', now());
$$;

-- 驗證失敗時回傳錯誤，讓外層 RPC 正常結束，保留失敗次數（丟出例外會使交易回復）。
create or replace function public.clock_correction_auth_employee(
  p_code text,
  p_pin text,
  out employee public.clock_employees,
  out error text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_site bigint := clock_private.current_site();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_key text;
  v_hash text;
begin
  if v_code = '' then
    perform public.clock_correction_fail('請輸入員工代號');
  end if;
  if p_pin is null or p_pin = '' then
    perform public.clock_correction_fail('請輸入 PIN');
  end if;
  if v_site is null then
    error := '目前不在公司網路，無法使用補打卡申請';
    return;
  end if;

  v_code := left(v_code, 20);
  v_key := v_site || ':' || v_code;
  perform pg_advisory_xact_lock(hashtext('clock_emp:' || v_key));
  if clock_private.locked('emp', v_key) then
    error := 'PIN 錯誤次數過多，請 10 分鐘後再試，或請管理者重設 PIN';
    return;
  end if;

  select * into employee from public.clock_employees e where e.site_id = v_site and e.code = v_code;
  v_hash := coalesce(employee.pin_hash, extensions.gen_salt('bf', 8));
  if extensions.crypt(left(p_pin, 72), v_hash) is distinct from employee.pin_hash then
    perform clock_private.fail('emp', v_key);
    employee := null;
    error := '員工代號或 PIN 錯誤';
    return;
  end if;

  delete from public.clock_attempts where kind = 'emp' and key = v_key;
  if not employee.active then
    employee := null;
    error := '此員工已停用，請洽管理者';
    return;
  end if;
end;
$$;

create or replace function public.clock_correction_require_admin(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- 沿用既有後台登入檢查：token 無效時會丟出「登入已過期」
  perform clock_private.require_admin(p_token);
end;
$$;

-- 員工：送出補打卡申請
create or replace function public.clock_correction_submit(
  p_code text,
  p_pin text,
  p_date date,
  p_type text,
  p_time time,
  p_reason text
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  emp public.clock_employees;
  today date := public.clock_correction_now()::date;
  now_time time := public.clock_correction_now()::time;
  new_id bigint;
  auth_error text;
  auth_result record;
begin
  select a.* into auth_result
  from public.clock_correction_auth_employee(p_code, p_pin) a;
  emp := auth_result.employee;
  auth_error := auth_result.error;
  if auth_error is not null then
    return json_build_object('ok', false, 'error', auth_error);
  end if;
  if emp.id is null then
    raise exception '員工驗證失敗';
  end if;
  if p_type is null or p_type not in ('in', 'out', 'break_out', 'break_back') then
    return json_build_object('ok', false, 'error', '請選擇打卡類型');
  end if;
  if p_date is null or p_time is null then
    return json_build_object('ok', false, 'error', '請選擇日期與時間');
  end if;
  if p_date > today or (p_date = today and p_time > now_time) then
    return json_build_object('ok', false, 'error', '不能申請未來的時間');
  end if;
  if p_date < today - 30 then
    return json_build_object('ok', false, 'error', '只能申請最近 30 天內的補打卡');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 2 then
    return json_build_object('ok', false, 'error', '請填寫補打卡原因');
  end if;
  if char_length(btrim(p_reason)) > 200 then
    return json_build_object('ok', false, 'error', '補打卡原因最多 200 字');
  end if;
  if exists (
    select 1 from public.clock_correction_requests r
    where r.employee_id = emp.id and r.work_date = p_date and r.punch_type = p_type and r.status = 'pending'
  ) then
    return json_build_object('ok', false, 'error', '同一天同一類型已有待審核的申請');
  end if;

  insert into public.clock_correction_requests(employee_id, site_id, work_date, punch_type, punch_time, reason)
  values (emp.id, emp.site_id, p_date, p_type, p_time, btrim(p_reason))
  returning id into new_id;

  return json_build_object('ok', true, 'id', new_id, 'name', emp.name);
exception
  when unique_violation then
    return json_build_object('ok', false, 'error', '同一天同一類型已有待審核的申請');
end;
$$;

-- 員工：查看自己最近的申請
create or replace function public.clock_correction_list(p_code text, p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  emp public.clock_employees;
  auth_error text;
  auth_result record;
begin
  select a.* into auth_result
  from public.clock_correction_auth_employee(p_code, p_pin) a;
  emp := auth_result.employee;
  auth_error := auth_result.error;
  if auth_error is not null then
    -- 回傳 HTTP 錯誤以顯示訊息，同時保留失敗次數
    perform set_config('response.status', '400', true);
    return json_build_object('code', 'P0001', 'message', auth_error);
  end if;
  if emp.id is null then
    raise exception '員工驗證失敗';
  end if;
  return coalesce((
    select json_agg(row_to_json(x) order by x.created_at desc)
    from (
      select
        r.id,
        r.work_date as date,
        to_char(r.punch_time, 'HH24:MI') as time,
        r.punch_type as type,
        r.reason,
        r.status,
        r.admin_note,
        to_char(timezone('Asia/Taipei', r.created_at), 'YYYY-MM-DD HH24:MI') as created_at,
        to_char(timezone('Asia/Taipei', r.decided_at), 'YYYY-MM-DD HH24:MI') as decided_at
      from public.clock_correction_requests r
      where r.employee_id = emp.id
      order by r.created_at desc
      limit 20
    ) x
  ), '[]'::json);
end;
$$;

-- 後台：列出申請。p_status 可為 pending / approved / rejected / all
create or replace function public.clock_admin_corrections(
  p_token text,
  p_site bigint,
  p_status text default 'pending'
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.clock_correction_require_admin(p_token);
  return coalesce((
    select json_agg(row_to_json(x) order by x.created_at desc)
    from (
      select
        r.id,
        e.code,
        e.name,
        r.work_date as date,
        to_char(r.punch_time, 'HH24:MI') as time,
        r.punch_type as type,
        r.reason,
        r.status,
        r.admin_note,
        r.record_id,
        to_char(timezone('Asia/Taipei', r.created_at), 'YYYY-MM-DD HH24:MI') as created_at,
        to_char(timezone('Asia/Taipei', r.decided_at), 'YYYY-MM-DD HH24:MI') as decided_at
      from public.clock_correction_requests r
      join public.clock_employees e on e.id = r.employee_id
      where r.site_id = p_site
        and (p_status is null or p_status = 'all' or r.status = p_status)
      order by r.created_at desc
      limit 200
    ) x
  ), '[]'::json);
end;
$$;

create or replace function public.clock_admin_correction_pending_count(p_token text, p_site bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.clock_correction_require_admin(p_token);
  return (
    select count(*)::integer
    from public.clock_correction_requests r
    where r.site_id = p_site and r.status = 'pending'
  );
end;
$$;

-- 後台：核准或退回。核准時呼叫既有 clock_admin_record_add，寫入格式與手動補登相同。
create or replace function public.clock_admin_correction_decide(
  p_token text,
  p_id bigint,
  p_approve boolean,
  p_note text default null
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  req public.clock_correction_requests;
  note_text text;
  new_record_id bigint;
begin
  perform public.clock_correction_require_admin(p_token);

  select * into req from public.clock_correction_requests where id = p_id for update;
  if req.id is null then
    perform public.clock_correction_fail('找不到這筆申請');
  end if;
  if req.status <> 'pending' then
    perform public.clock_correction_fail('這筆申請已經審核過了');
  end if;
  if p_approve is null then
    perform public.clock_correction_fail('請選擇核准或退回');
  end if;

  if not p_approve then
    update public.clock_correction_requests
      set status = 'rejected',
          admin_note = nullif(btrim(coalesce(p_note, '')), ''),
          decided_at = now()
      where id = req.id;
    return json_build_object('ok', true, 'status', 'rejected');
  end if;

  note_text := btrim(left('補打卡申請：' || req.reason || case when nullif(btrim(coalesce(p_note, '')), '') is null then '' else '／' || btrim(p_note) end, 200));

  perform public.clock_admin_record_add(
    p_token,
    req.employee_id,
    req.punch_type,
    req.work_date,
    req.punch_time,
    note_text
  );

  select r.id into new_record_id
  from public.clock_records r
  where r.employee_id = req.employee_id
    and r.work_date = req.work_date
    and r.type = req.punch_type
    and r.source = 'admin'
    and coalesce(r.voided, false) = false
    and r.note = note_text
  order by r.id desc
  limit 1;

  update public.clock_correction_requests
    set status = 'approved',
        admin_note = nullif(btrim(coalesce(p_note, '')), ''),
        record_id = new_record_id,
        decided_at = now()
    where id = req.id;

  return json_build_object('ok', true, 'status', 'approved', 'record_id', new_record_id);
end;
$$;

revoke all on function public.clock_correction_fail(text, text) from public, anon, authenticated;
revoke all on function public.clock_correction_now() from public, anon, authenticated;
revoke all on function public.clock_correction_auth_employee(text, text) from public, anon, authenticated;
revoke all on function public.clock_correction_require_admin(text) from public, anon, authenticated;

revoke all on function public.clock_correction_submit(text, text, date, text, time, text) from public, anon, authenticated;
revoke all on function public.clock_correction_list(text, text) from public, anon, authenticated;
revoke all on function public.clock_admin_corrections(text, bigint, text) from public, anon, authenticated;
revoke all on function public.clock_admin_correction_pending_count(text, bigint) from public, anon, authenticated;
revoke all on function public.clock_admin_correction_decide(text, bigint, boolean, text) from public, anon, authenticated;

grant execute on function public.clock_correction_submit(text, text, date, text, time, text) to anon, service_role;
grant execute on function public.clock_correction_list(text, text) to anon, service_role;
grant execute on function public.clock_admin_corrections(text, bigint, text) to anon, service_role;
grant execute on function public.clock_admin_correction_pending_count(text, bigint) to anon, service_role;
grant execute on function public.clock_admin_correction_decide(text, bigint, boolean, text) to anon, service_role;

notify pgrst, 'reload schema';

commit;

-- 執行後可用這段確認資料表沒有對公開金鑰開放（應失敗或 0 列且無權限）：
-- select * from public.clock_correction_requests;
