-- جدول الحفظ والمراجعة: الجداول والصلاحيات.
-- مفيش تسجيل دخول؛ اللي معاه اللينك الكامل (فيه مفتاح) يقرا ويعدّل، والمفتاح متخزن هنا hash بس.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.board_key (
  key_hash text primary key
);

create table public.weeks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  start_date date not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.days (
  id uuid primary key default gen_random_uuid(),
  week_id uuid not null references public.weeks (id),
  date date not null,
  plan text not null default '',
  done text not null default '',
  state text check (state in ('done', 'partial', 'missed')),
  rate text not null default '',
  unique (week_id, date)
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references public.days (id),
  position double precision not null default 0,
  plan text not null default '',
  state text check (state in ('done', 'partial', 'missed')),
  minutes text not null default '',
  rate text not null default '',
  deleted_at timestamptz
);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references public.days (id),
  position double precision not null default 0,
  text text not null default '',
  done boolean not null default false,
  deleted_at timestamptz
);

create index on public.reviews (day_id);
create index on public.goals (day_id);

create function public.has_board_key() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.board_key
    where key_hash = encode(sha256(convert_to(
      coalesce(current_setting('request.headers', true)::json ->> 'x-board-key', ''), 'UTF8')), 'hex')
  );
$$;

-- بيعمل أسبوع بأيامه السبعة مرة واحدة. لو فيه أسبوع متداخل معاه بيرجّعه بدل ما يكرره.
create function public.create_week(p_title text, p_start date) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_week uuid;
begin
  if not public.has_board_key() then
    raise exception 'invalid board key' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('create_week'));
  select id into v_week from public.weeks
    where deleted_at is null and start_date between p_start - 6 and p_start + 6
    order by start_date desc limit 1;
  if v_week is not null then
    return v_week;
  end if;
  insert into public.weeks (title, start_date) values (p_title, p_start) returning id into v_week;
  insert into public.days (week_id, date) select v_week, p_start + n from generate_series(0, 6) n;
  insert into public.reviews (day_id) select id from public.days where week_id = v_week;
  return v_week;
end;
$$;

alter table public.weeks enable row level security;
alter table public.days enable row level security;
alter table public.reviews enable row level security;
alter table public.goals enable row level security;

-- مفيش delete خالص: المسح بيحط deleted_at بس، فأي غلطة بترجع.
revoke all on public.weeks, public.days, public.reviews, public.goals from anon, authenticated;
grant select, insert, update on public.weeks, public.days, public.reviews, public.goals to anon;

create policy board on public.weeks for all to anon
  using ((select public.has_board_key())) with check ((select public.has_board_key()));
create policy board on public.days for all to anon
  using ((select public.has_board_key())) with check ((select public.has_board_key()));
create policy board on public.reviews for all to anon
  using ((select public.has_board_key())) with check ((select public.has_board_key()));
create policy board on public.goals for all to anon
  using ((select public.has_board_key())) with check ((select public.has_board_key()));

revoke execute on function public.has_board_key(), public.create_week(text, date) from public, authenticated;
grant execute on function public.has_board_key(), public.create_week(text, date) to anon;
