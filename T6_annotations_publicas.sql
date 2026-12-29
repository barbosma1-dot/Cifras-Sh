-- Marcações "para todos" (já aplicado no Supabase em 29/12/2026)
alter table public.chord_annotations add column if not exists is_public boolean not null default false;

create or replace function public.annotation_private_not_public()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.scope = 'user' then new.is_public := false; end if;
  return new;
end; $$;

drop trigger if exists chord_annotations_private_not_public on public.chord_annotations;
create trigger chord_annotations_private_not_public
  before insert or update on public.chord_annotations
  for each row execute function public.annotation_private_not_public();

grant select on public.chord_annotations to anon;
drop policy if exists chord_annotations_select_public on public.chord_annotations;
create policy chord_annotations_select_public on public.chord_annotations
  for select to anon, authenticated using (is_public and scope = 'mission');

update public.chord_annotations set is_public = true where scope = 'mission';
