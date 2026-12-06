-- Classroom App cloud schema.
-- Run once in Supabase Dashboard -> SQL Editor.

create table if not exists public.classroom_state (
    id smallint primary key check (id = 1),
    revision bigint not null default 0,
    initialized boolean not null default false,
    app_state jsonb,
    homework_data jsonb,
    updated_at timestamptz not null default now()
);

insert into public.classroom_state (id, revision, initialized)
values (1, 0, false)
on conflict (id) do nothing;

grant usage on schema public to authenticated;
grant select, update on public.classroom_state to authenticated;

create table if not exists public.classroom_members (
    user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.classroom_members enable row level security;

create or replace function public.is_classroom_member()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select exists (
        select 1
        from public.classroom_members
        where user_id = auth.uid()
    );
$$;
revoke all on function public.is_classroom_member() from public, anon;
grant execute on function public.is_classroom_member() to authenticated;

alter table public.classroom_state enable row level security;
drop policy if exists "Authenticated classroom users can read state" on public.classroom_state;
drop policy if exists "Authenticated classroom users can update state" on public.classroom_state;
create policy "Authenticated classroom users can read state"
    on public.classroom_state for select to authenticated using (public.is_classroom_member());
create policy "Authenticated classroom users can update state"
    on public.classroom_state for update to authenticated
    using (public.is_classroom_member()) with check (public.is_classroom_member());

create or replace function public.save_classroom_state(
    p_expected_revision bigint,
    p_app_state jsonb,
    p_homework_data jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
    current_revision bigint;
    next_revision bigint;
    saved_at timestamptz;
begin
    select revision into current_revision
    from public.classroom_state
    where id = 1
    for update;

    if current_revision is null then
        raise exception 'Classroom state row is missing';
    end if;
    if current_revision <> p_expected_revision then
        raise exception 'SYNC_CONFLICT: another device has saved newer data';
    end if;

    next_revision := current_revision + 1;
    saved_at := now();
    update public.classroom_state
    set revision = next_revision,
        initialized = true,
        app_state = p_app_state,
        homework_data = p_homework_data,
        updated_at = saved_at
    where id = 1;

    return jsonb_build_object(
        'revision', next_revision,
        'updatedAt', saved_at
    );
end;
$$;

revoke all on function public.save_classroom_state(bigint, jsonb, jsonb) from public, anon;
grant execute on function public.save_classroom_state(bigint, jsonb, jsonb) to authenticated;

create table if not exists public.question_images (
    id text primary key check (id ~ '^[A-Za-z0-9._-]{1,80}$'),
    class_key text not null check (class_key ~ '^S[1-6]-(AB|CDE)$'),
    name text not null default '題目圖片',
    mime_type text not null default 'application/octet-stream',
    created_at bigint not null default 0,
    modified_at bigint not null default 0,
    strokes jsonb not null default '[]'::jsonb,
    deleted boolean not null default false,
    sync_disabled boolean not null default false,
    converted_from_heic boolean not null default false
);

alter table public.question_images enable row level security;
grant select, insert, update, delete on public.question_images to authenticated;
create index if not exists question_images_class_key_idx on public.question_images (class_key);
drop policy if exists "Authenticated classroom users can read images" on public.question_images;
drop policy if exists "Authenticated classroom users can add images" on public.question_images;
drop policy if exists "Authenticated classroom users can update images" on public.question_images;
drop policy if exists "Authenticated classroom users can delete images" on public.question_images;
create policy "Authenticated classroom users can read images"
    on public.question_images for select to authenticated using (public.is_classroom_member());
create policy "Authenticated classroom users can add images"
    on public.question_images for insert to authenticated with check (public.is_classroom_member());
create policy "Authenticated classroom users can update images"
    on public.question_images for update to authenticated
    using (public.is_classroom_member()) with check (public.is_classroom_member());
create policy "Authenticated classroom users can delete images"
    on public.question_images for delete to authenticated using (public.is_classroom_member());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'question-images',
    'question-images',
    false,
    31457280,
    array['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'application/octet-stream']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users can read classroom images" on storage.objects;
drop policy if exists "Authenticated users can upload classroom images" on storage.objects;
drop policy if exists "Authenticated users can update classroom images" on storage.objects;
drop policy if exists "Authenticated users can delete classroom images" on storage.objects;
create policy "Authenticated users can read classroom images"
    on storage.objects for select to authenticated
    using (bucket_id = 'question-images' and public.is_classroom_member());
create policy "Authenticated users can upload classroom images"
    on storage.objects for insert to authenticated
    with check (bucket_id = 'question-images' and public.is_classroom_member());
create policy "Authenticated users can update classroom images"
    on storage.objects for update to authenticated
    using (bucket_id = 'question-images' and public.is_classroom_member())
    with check (bucket_id = 'question-images' and public.is_classroom_member());
create policy "Authenticated users can delete classroom images"
    on storage.objects for delete to authenticated
    using (bucket_id = 'question-images' and public.is_classroom_member());
