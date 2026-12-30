-- INVENTUR-APP: Datenbank einrichten (Supabase -> SQL Editor)
-- 1) Alles einfügen  2) Run  3) Das angezeigte Passwort aufschreiben
-- Kann gefahrlos nochmals ausgeführt werden: vorhandene Zählungen bleiben erhalten.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.inv_admin (
  id int primary key default 1 check (id = 1),
  hash text not null
);
create table if not exists public.inv_filialen (
  id text primary key,
  name text not null,
  pin text,
  offen boolean not null default true,
  runde int not null default floor(random() * 1000000000)::int, -- ändert sich bei "Zählung löschen"
  artikel_version int not null default 1 -- steigt bei neuem Artikel-Import
);
alter table public.inv_filialen add column if not exists pin text;
create table if not exists public.inv_artikel (
  filiale text not null references public.inv_filialen(id) on delete cascade,
  product_id text not null,
  pos int not null,
  menge numeric,
  barcode text,                          -- leer = in etron FALSE (kein Barcode)
  location text not null,
  primary key (filiale, product_id)
);
create sequence if not exists public.inv_seq;
create table if not exists public.inv_buchungen (
  id uuid primary key,
  filiale text not null references public.inv_filialen(id) on delete cascade,
  product_id text,                       -- leer = unbekannter Barcode
  barcode text,
  notiz text,
  menge numeric not null check (menge >= 0 and menge <= 99999),
  wer text not null,
  zeit timestamptz not null,
  storniert boolean not null default false,
  seq bigint not null
);
create index if not exists inv_buchungen_seq on public.inv_buchungen (filiale, seq);
create table if not exists public.inv_sitzungen (
  token uuid primary key default gen_random_uuid(),
  filiale text references public.inv_filialen(id) on delete cascade,
  admin boolean not null default false,
  wer text,
  wartend int not null default 0,
  zuletzt timestamptz not null default now()
);
create table if not exists public.inv_fehlversuche (
  wo text not null,
  zeit timestamptz not null default now()
);

-- Niemand darf direkt an die Tabellen, nur über die Funktionen unten.
alter table public.inv_admin enable row level security;
alter table public.inv_filialen enable row level security;
alter table public.inv_artikel enable row level security;
alter table public.inv_buchungen enable row level security;
alter table public.inv_sitzungen enable row level security;
alter table public.inv_fehlversuche enable row level security;
revoke all on public.inv_admin, public.inv_filialen, public.inv_artikel,
  public.inv_buchungen, public.inv_sitzungen, public.inv_fehlversuche from public, anon, authenticated;
revoke all on sequence public.inv_seq from public, anon, authenticated;

-- ---------- Mitarbeiter ----------
create or replace function public.inv_filialliste() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]')
  from public.inv_filialen where pin is not null
$$;

create or replace function public.inv_login(p_filiale text, p_pin text, p_wer text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare f public.inv_filialen; t uuid;
begin
  if (select count(*) from public.inv_fehlversuche where wo = p_filiale and zeit > now() - interval '10 minutes') >= 15 then
    return jsonb_build_object('fehler', 'zuviele');
  end if;
  select * into f from public.inv_filialen where id = p_filiale;
  if f.pin is null or p_pin is distinct from f.pin then
    insert into public.inv_fehlversuche(wo) values (left(p_filiale, 50));
    return jsonb_build_object('fehler', 'pin');
  end if;
  insert into public.inv_sitzungen(filiale, wer) values (f.id, left(p_wer, 40)) returning token into t;
  return jsonb_build_object('token', t, 'filiale', f.id, 'name', f.name);
end $$;

create or replace function public.inv_artikel_laden(p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.inv_sitzungen; f public.inv_filialen;
begin
  select * into s from public.inv_sitzungen where token = p_token and not admin;
  if s.token is null then return jsonb_build_object('fehler', 'sitzung'); end if;
  select * into f from public.inv_filialen where id = s.filiale;
  return jsonb_build_object('version', f.artikel_version, 'runde', f.runde, 'artikel', coalesce(
    (select jsonb_agg(jsonb_build_array(product_id, barcode) order by pos)
     from public.inv_artikel where filiale = f.id), '[]'));
end $$;

-- Schickt neue Zählungen und holt die der Kollegen. Mehrfaches Senden schadet nicht (gleiche id).
create or replace function public.inv_sync(p_token uuid, p_buchungen jsonb, p_seit bigint, p_runde int, p_wartend int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.inv_sitzungen; f public.inv_filialen; ok jsonb := '[]'; seit bigint;
begin
  select * into s from public.inv_sitzungen where token = p_token and not admin;
  if s.token is null then return jsonb_build_object('fehler', 'sitzung'); end if;
  if jsonb_array_length(p_buchungen) > 0 then
    perform pg_advisory_xact_lock(hashtext('inv' || s.filiale));
  end if;
  select * into f from public.inv_filialen where id = s.filiale;
  if f.offen and jsonb_array_length(p_buchungen) > 0 then
    insert into public.inv_buchungen(id, filiale, product_id, barcode, notiz, menge, wer, zeit, storniert, seq)
    select (b->>'id')::uuid, f.id, b->>'product_id', left(b->>'barcode', 60), left(b->>'notiz', 200),
           (b->>'menge')::numeric, left(b->>'wer', 40), (b->>'zeit')::timestamptz,
           coalesce((b->>'storniert')::boolean, false), nextval('public.inv_seq')
    from jsonb_array_elements(p_buchungen) b
    where (b->>'runde')::int = f.runde
    on conflict (id) do update
      set storniert = public.inv_buchungen.storniert or excluded.storniert, seq = excluded.seq
      where public.inv_buchungen.filiale = excluded.filiale;
    select jsonb_agg(b->>'id') into ok from jsonb_array_elements(p_buchungen) b;
  end if;
  update public.inv_sitzungen set zuletzt = now(),
    wartend = greatest(p_wartend - jsonb_array_length(ok), 0) where token = s.token;
  seit := case when p_runde = f.runde then p_seit else 0 end;
  return jsonb_build_object('ok', ok, 'offen', f.offen, 'runde', f.runde, 'version', f.artikel_version,
    'buchungen', coalesce((select jsonb_agg(to_jsonb(x) - 'filiale' order by x.seq)
      from public.inv_buchungen x where x.filiale = f.id and x.seq > seit), '[]'));
end $$;

-- ---------- Admin ----------
create or replace function public.inv_ist_admin(p_token uuid) returns boolean
language sql security definer set search_path = '' as $$
  select exists (select 1 from public.inv_sitzungen where token = p_token and admin and zuletzt > now() - interval '7 days')
$$;

create or replace function public.inv_admin_login(p_passwort text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h text; t uuid;
begin
  if (select count(*) from public.inv_fehlversuche where wo = '#admin' and zeit > now() - interval '10 minutes') >= 10 then
    return jsonb_build_object('fehler', 'zuviele');
  end if;
  select hash into h from public.inv_admin;
  if h is null or extensions.crypt(p_passwort, h) <> h then
    insert into public.inv_fehlversuche(wo) values ('#admin');
    return jsonb_build_object('fehler', 'pin');
  end if;
  insert into public.inv_sitzungen(admin, wer) values (true, 'Admin') returning token into t;
  return jsonb_build_object('token', t);
end $$;

create or replace function public.inv_admin_uebersicht(p_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.inv_ist_admin(p_token) then return jsonb_build_object('fehler', 'sitzung'); end if;
  return jsonb_build_object('filialen', coalesce((select jsonb_agg(jsonb_build_object(
    'id', f.id, 'name', f.name, 'offen', f.offen, 'pin', f.pin,
    'artikel', (select count(*) from public.inv_artikel a where a.filiale = f.id),
    'gezaehlt', (select count(distinct a.product_id) from public.inv_artikel a
        join public.inv_buchungen b on b.filiale = a.filiale and b.product_id = a.product_id
        where a.filiale = f.id and not b.storniert),
    'unbekannt', (select count(*) from public.inv_buchungen b where b.filiale = f.id and b.product_id is null and not b.storniert),
    'geraete', coalesce((select jsonb_agg(jsonb_build_object('wer', s.wer, 'wartend', s.wartend, 'zuletzt', s.zuletzt) order by s.zuletzt desc)
        from public.inv_sitzungen s where s.filiale = f.id and s.zuletzt > now() - interval '3 days'), '[]')
  ) order by f.name) from public.inv_filialen f), '[]'));
end $$;

create or replace function public.inv_admin_import(p_token uuid, p_filiale text, p_name text, p_pin text, p_artikel jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.inv_ist_admin(p_token) then return jsonb_build_object('fehler', 'sitzung'); end if;
  insert into public.inv_filialen(id, name, pin) values (p_filiale, p_name, p_pin)
    on conflict (id) do update set artikel_version = public.inv_filialen.artikel_version + 1, pin = coalesce(public.inv_filialen.pin, excluded.pin);
  delete from public.inv_artikel where filiale = p_filiale;
  insert into public.inv_artikel(filiale, pos, product_id, menge, barcode, location)
    select p_filiale, n, a->>0, (a->>1)::numeric, a->>2, a->>3
    from jsonb_array_elements(p_artikel) with ordinality x(a, n);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_admin_filiale(p_token uuid, p_filiale text, p_name text, p_pin text, p_offen boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.inv_ist_admin(p_token) then return jsonb_build_object('fehler', 'sitzung'); end if;
  perform pg_advisory_xact_lock(hashtext('inv' || p_filiale));
  update public.inv_filialen set name = coalesce(p_name, name), offen = coalesce(p_offen, offen),
    pin = coalesce(p_pin, pin)
    where id = p_filiale;
  if p_pin is not null then
    delete from public.inv_sitzungen where filiale = p_filiale;
    delete from public.inv_fehlversuche where wo = p_filiale;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_admin_loeschen(p_token uuid, p_filiale text, p_ganz boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.inv_ist_admin(p_token) then return jsonb_build_object('fehler', 'sitzung'); end if;
  perform pg_advisory_xact_lock(hashtext('inv' || p_filiale));
  if p_ganz then
    delete from public.inv_filialen where id = p_filiale;
  else
    delete from public.inv_buchungen where filiale = p_filiale;
    update public.inv_filialen set runde = runde + 1, offen = true where id = p_filiale;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_admin_daten(p_token uuid, p_filiale text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.inv_ist_admin(p_token) then return jsonb_build_object('fehler', 'sitzung'); end if;
  return jsonb_build_object(
    'artikel', coalesce((select jsonb_agg(jsonb_build_array(product_id, menge, barcode, location) order by pos)
      from public.inv_artikel where filiale = p_filiale), '[]'),
    'buchungen', coalesce((select jsonb_agg(to_jsonb(b) order by b.zeit) from public.inv_buchungen b where b.filiale = p_filiale), '[]'));
end $$;

revoke execute on function public.inv_ist_admin(uuid) from public, anon, authenticated;
grant usage on schema public to anon;
grant execute on function
  public.inv_filialliste(), public.inv_login(text, text, text), public.inv_artikel_laden(uuid),
  public.inv_sync(uuid, jsonb, bigint, int, int), public.inv_admin_login(text), public.inv_admin_uebersicht(uuid),
  public.inv_admin_import(uuid, text, text, text, jsonb), public.inv_admin_filiale(uuid, text, text, text, boolean),
  public.inv_admin_loeschen(uuid, text, boolean), public.inv_admin_daten(uuid, text)
to anon;

-- ---------- Admin-Passwort: wird erzeugt und unten als Ergebnis angezeigt ----------
-- Vergessen? Einfach das ganze Skript nochmals ausführen, dann gibt es ein neues.
delete from public.inv_sitzungen where admin;
delete from public.inv_fehlversuche where wo = '#admin';
with neu as materialized (
  select encode(extensions.gen_random_bytes(6), 'hex') as pw
), gespeichert as (
  insert into public.inv_admin(id, hash)
  select 1, extensions.crypt(pw, extensions.gen_salt('bf', 8)) from neu
  on conflict (id) do update set hash = excluded.hash
  returning id
)
select pw as "DEIN PASSWORT - JETZT AUFSCHREIBEN" from neu, gespeichert;
