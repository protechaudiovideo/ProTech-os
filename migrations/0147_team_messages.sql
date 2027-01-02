-- Internal messages. Public rooms are visible to all active staff; private
-- rooms require an explicit membership. No customer or Slack data is copied.
CREATE TABLE core.chat_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('channel','project','group','direct')),
  name text NOT NULL DEFAULT '',
  private boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  announcement boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES core.users(id),
  direct_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (private OR kind='channel'),
  CHECK ((kind='direct') = (direct_key IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX chat_public_names ON core.chat_rooms(kind, lower(name)) WHERE NOT private AND NOT archived;
--> statement-breakpoint
CREATE TABLE core.chat_members (
  room_id uuid NOT NULL REFERENCES core.chat_rooms(id),
  user_id uuid NOT NULL REFERENCES core.users(id),
  last_read bigint NOT NULL DEFAULT 0,
  favorite boolean NOT NULL DEFAULT false,
  notify text NOT NULL DEFAULT 'default' CHECK (notify IN ('default','all','mute')),
  PRIMARY KEY(room_id,user_id)
);
--> statement-breakpoint
CREATE TABLE core.chat_prefs (
  user_id uuid PRIMARY KEY REFERENCES core.users(id),
  prefs jsonb NOT NULL DEFAULT '{}',
  active_room uuid REFERENCES core.chat_rooms(id),
  seen_at timestamptz
);
--> statement-breakpoint
CREATE TABLE core.chat_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial UNIQUE NOT NULL,
  room_id uuid NOT NULL REFERENCES core.chat_rooms(id),
  author_id uuid NOT NULL REFERENCES core.users(id),
  body text NOT NULL DEFAULT '',
  parent_id uuid,
  request_id text NOT NULL,
  request_digest text,
  mentions uuid[] NOT NULL DEFAULT '{}',
  everyone boolean NOT NULL DEFAULT false,
  pinned boolean NOT NULL DEFAULT false,
  edited boolean NOT NULL DEFAULT false,
  deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(author_id, request_id),
  UNIQUE(room_id,id),
  FOREIGN KEY(room_id,parent_id) REFERENCES core.chat_posts(room_id,id)
);
--> statement-breakpoint
CREATE INDEX chat_posts_room_seq ON core.chat_posts(room_id,seq);
--> statement-breakpoint
CREATE INDEX chat_posts_thread ON core.chat_posts(parent_id,seq) WHERE parent_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.chat_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES core.chat_rooms(id),
  owner_id uuid NOT NULL REFERENCES core.users(id),
  post_id uuid,
  name text NOT NULL,
  type text NOT NULL,
  size integer NOT NULL CHECK (size >= 0),
  key text NOT NULL,
  ready boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(room_id,post_id) REFERENCES core.chat_posts(room_id,id)
);
--> statement-breakpoint
CREATE INDEX chat_files_post ON core.chat_files(post_id);
--> statement-breakpoint
CREATE TABLE core.chat_reactions (
  post_id uuid NOT NULL REFERENCES core.chat_posts(id),
  user_id uuid NOT NULL REFERENCES core.users(id),
  emoji text NOT NULL,
  PRIMARY KEY(post_id,user_id,emoji)
);
--> statement-breakpoint
CREATE TABLE core.chat_saved (
  post_id uuid NOT NULL REFERENCES core.chat_posts(id),
  user_id uuid NOT NULL REFERENCES core.users(id),
  PRIMARY KEY(post_id,user_id)
);
--> statement-breakpoint
INSERT INTO core.chat_rooms(kind,name,announcement) VALUES
 ('channel','general',false), ('channel','announcements',true),
 ('channel','inventory',false), ('channel','deliveries',false),
 ('channel','photos',false), ('channel','weekly-meeting',false),
 ('channel','apps-ideas-dev',false), ('channel','video-ideas',false);
