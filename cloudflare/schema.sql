-- Base D1 du site. Exécution : npm run db:schema (sans effet si la table existe).
create table if not exists catalogs (
  id             text    primary key,
  -- Identifiant d'URL : /c/{slug} (minuscules, chiffres et tirets).
  slug           text    not null unique check (length(slug) between 1 and 80 and slug not glob '*[^a-z0-9-]*'),
  title          text    not null check (length(title) between 1 and 200),
  description    text,
  page_count     integer not null default 0 check (page_count >= 0),
  -- Dimensions en px des pages rendues ; hd_width : pages haute définition, null si absentes.
  page_width     integer check (page_width > 0),
  page_height    integer check (page_height > 0),
  hd_width       integer check (hd_width > 0),
  cover_url      text,
  accent_color   text    not null default '#111111',
  allow_download integer not null default 0 check (allow_download in (0, 1)),
  pdf_url        text,
  -- Sommaire cliquable (JSON, voir src/lib/toc.ts) ; null s'il n'a jamais été préparé.
  -- Base créée avant : alter table catalogs add column toc text;
  toc            text,
  -- 0 : lien désactivé depuis l'administration (rien n'est supprimé).
  is_active      integer not null default 1 check (is_active in (0, 1)),
  created_at     text    not null
);
create index if not exists catalogs_created_at_idx on catalogs (created_at desc);
