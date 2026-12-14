-- Actieradius e-bussen: eenmalig uitvoeren in Supabase → SQL Editor
-- Maakt twee tabellen: bussen (kenteken + accucapaciteit) en shifts (vertrek + terugkomst per shift).

create table if not exists public.actieradius_bussen (
  kenteken    text primary key,
  cap_kwh     numeric,
  type        text,
  actief      boolean not null default true,
  updated_at  timestamptz not null default now()
);

create table if not exists public.actieradius_shifts (
  id           uuid primary key default gen_random_uuid(),
  kenteken     text not null,
  datum        date not null,
  shift        text not null check (shift in ('Ochtend','Middag','Periode')),
  chauffeur    text,
  vertrek_at   timestamptz,
  km_vertrek   numeric,
  soc_vertrek  numeric check (soc_vertrek between 0 and 100),
  terug_at     timestamptz,
  km_terug     numeric,
  soc_terug    numeric check (soc_terug between 0 and 100),
  km           numeric,          -- alleen voor Samsara-import (periodetotaal)
  kwh          numeric,          -- alleen voor Samsara-import
  snelweg      boolean,
  kachel       boolean,
  opmerking    text,
  bron         text not null default 'chauffeur' check (bron in ('chauffeur','samsara')),
  created_at   timestamptz not null default now()
);

create index if not exists actieradius_shifts_open on public.actieradius_shifts (kenteken, datum) where terug_at is null;
create index if not exists actieradius_shifts_datum on public.actieradius_shifts (datum desc);

alter table public.actieradius_bussen enable row level security;
alter table public.actieradius_shifts enable row level security;

-- De pagina werkt met de publieke (publishable) sleutel. Iedereen met de link kan lezen en schrijven;
-- de pincode in de pagina verbergt alleen het beheerscherm.
create policy "ar bussen lezen"     on public.actieradius_bussen for select to anon using (true);
create policy "ar bussen schrijven" on public.actieradius_bussen for insert to anon with check (true);
create policy "ar bussen wijzigen"  on public.actieradius_bussen for update to anon using (true) with check (true);
create policy "ar bussen wissen"    on public.actieradius_bussen for delete to anon using (true);

create policy "ar shifts lezen"     on public.actieradius_shifts for select to anon using (true);
create policy "ar shifts schrijven" on public.actieradius_shifts for insert to anon with check (true);
create policy "ar shifts wijzigen"  on public.actieradius_shifts for update to anon using (true) with check (true);
create policy "ar shifts wissen"    on public.actieradius_shifts for delete to anon using (true);
