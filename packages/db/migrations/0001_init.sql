-- Azara's database, described in docs/06 section 3. The roles azara_app,
-- azara_attester and azara_migrator exist before this runs.

-- ------------------------------------------------------------------- chain

-- The newest blocks the indexer has seen. One row.
create table chain_head (
  id boolean primary key default true check (id),
  latest_block bigint not null,
  latest_time bigint not null,
  safe_block bigint not null,
  safe_time bigint not null,
  updated_at timestamptz not null default now()
);

create table chain_cursors (
  stream text primary key,                      -- 'contracts' or 'token:0x…'
  start_block bigint not null,
  next_block bigint not null,                   -- every block before this one is stored and final
  updated_at timestamptz not null default now()
);

-- Every event of Azara's contracts as the chain returned it. All tables below this
-- one, up to fundings, can be rebuilt from it.
create table chain_events (
  block_number bigint not null,
  log_index integer not null,
  block_hash text not null,
  block_time bigint not null,
  tx_hash text not null,
  distributor text not null,                    -- the distributor this event belongs to
  address text not null,                        -- the contract that emitted it
  topics text[] not null,
  data text not null,
  primary key (block_number, log_index)
);
create index on chain_events (distributor, block_number, log_index);

create table factories (
  address text primary key,
  chain_id bigint not null,
  deploy_block bigint not null,
  publisher text not null,
  attester text not null,
  params jsonb not null,
  retired boolean not null default false
);

create table distributors (
  address text primary key,
  factory text not null,
  owner text not null,
  pending_owner text,
  asset text not null,
  publisher text not null,
  attester text not null,
  policy_hash text not null,
  review_period bigint not null,
  claim_window bigint not null,
  role_delay bigint not null,
  stale_after bigint not null,
  start_at bigint not null,
  next_period_start bigint not null,
  epoch_count integer not null default 0,
  pending_roles jsonb,
  pending_policy jsonb,
  created_block bigint not null,
  created_tx text not null,
  created_time bigint not null
);
create index on distributors (owner);
create index on distributors (policy_hash);

create table splitters (
  address text primary key,
  distributor text not null references distributors deferrable initially deferred,
  beneficiary text not null,
  share_bps integer not null,
  total_received numeric(78, 0) not null default 0,
  total_shared numeric(78, 0) not null default 0,
  created_tx text not null
);
create index on splitters (distributor);

create table epochs (
  distributor text not null references distributors deferrable initially deferred,
  id integer not null,
  publisher text not null,                      -- the operator that proposed it
  status text not null check (status in ('proposed', 'review', 'cancelled', 'closed')),
  root text not null,
  data_hash text not null,
  policy_hash text not null,
  data_uri text not null,
  pool numeric(78, 0) not null,
  total numeric(78, 0) not null,
  claimed numeric(78, 0) not null default 0,
  claimed_count integer not null default 0,
  recipients bigint not null,
  period_start bigint not null,
  period_end bigint not null,
  start_block bigint not null,
  end_block bigint not null,
  proposed_block bigint not null,
  proposed_at bigint not null,
  claimable_at bigint,
  expires_at bigint,
  propose_tx text not null,
  attest_tx text,
  cancel_tx text,
  cancelled_by text,
  cancelled_as text check (cancelled_as in ('issuer', 'publisher', 'attester', 'anyone')),
  cancelled_at bigint,
  close_tx text,
  primary key (distributor, id)
);
create index on epochs (data_hash);

create table claims (
  distributor text not null,
  epoch_id integer not null,
  account text not null,
  sent_to text not null,
  amount numeric(78, 0) not null,
  tx_hash text not null,
  block_time bigint not null,
  primary key (distributor, epoch_id, account)
);
create index on claims (account);

create table fundings (
  block_number bigint not null,
  log_index integer not null,
  distributor text not null references distributors deferrable initially deferred,
  tx_hash text not null,
  from_address text not null,
  amount numeric(78, 0) not null,
  via_splitter boolean not null,
  block_time bigint not null,
  primary key (block_number, log_index)
);
create index on fundings (distributor, block_number, log_index);

-- ------------------------------------------------------------------ tokens

create table tokens (
  address text primary key,
  symbol text not null,
  name text not null,
  decimals integer not null,
  status text not null default 'ok' check (status in ('ok', 'unreliable', 'over_capacity')),
  checked_at timestamptz not null default now()
);

create table token_transfers (
  token text not null,
  block_number bigint not null,
  log_index integer not null,
  from_address text not null,
  to_address text not null,
  amount numeric(78, 0) not null,
  primary key (token, block_number, log_index)
);

-- Balances after every transfer before `block_number`.
create table balance_checkpoints (
  token text not null,
  block_number bigint not null,
  account text not null,
  balance numeric(78, 0) not null,
  primary key (token, block_number, account)
);

-- ------------------------------------------------------------ distribution

create table policies (
  hash text primary key,
  body jsonb not null,
  canonical text not null,                      -- the exact text that was hashed
  created_at timestamptz not null default now()
);

create table ledgers (
  data_hash text primary key,
  body_gzip bytea not null,
  raw_bytes integer not null,
  result_gzip bytea not null,
  tree bytea not null,                          -- all nodes, 32 bytes each, for proofs
  created_at timestamptz not null default now()
);
-- Stored without compression, so that Postgres can read single nodes out of it.
alter table ledgers alter column tree set storage external;

create table payouts (
  distributor text not null,
  epoch_id integer not null,
  account text not null,
  data_hash text not null,
  weight numeric(78, 0) not null,
  amount numeric(78, 0) not null,
  tree_index integer not null,
  primary key (distributor, epoch_id, account)
);
create index on payouts (account);
-- The table of an epoch, largest payout first.
create index on payouts (distributor, epoch_id, amount, account);

create table epoch_jobs (
  distributor text not null,
  period_start bigint not null,
  period_end bigint,                            -- the end that was last computed or rolled over
  state text not null check (state in ('building', 'built', 'proposed', 'held', 'rolled_over', 'done')),
  attempt integer not null default 0,
  epoch_id integer,
  data_hash text,
  last_error_code text,
  last_error text,
  next_run_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (distributor, period_start)
);

-- One row for every transaction a service wants to send. `purpose` is unique, which
-- is what keeps a restarted service from sending the same thing twice.
create table outbox_txs (
  id bigint primary key generated always as identity,
  sender text not null,
  purpose text not null unique,
  to_address text,                              -- null creates a contract
  data text not null,
  value numeric(78, 0) not null default 0,
  status text not null default 'queued' check (status in ('queued', 'sent', 'confirmed', 'failed')),
  nonce integer,
  tx_hash text,
  raw text,                                     -- the signed transaction, to send again byte for byte
  gas_used numeric(78, 0),
  fee_paid numeric(78, 0),
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on outbox_txs (sender, status);

create table profiles (
  distributor text primary key,
  name text not null,
  description text not null default '',
  website text,
  signer text not null,
  nonce bigint not null,
  updated_at timestamptz not null default now()
);

-- -------------------------------------------------------------- operations

create table contract_artifacts (
  name text not null,
  commit text not null,
  standard_json jsonb not null,
  abi jsonb not null,
  bytecode text not null,
  primary key (name, commit)
);

create table source_checks (
  address text primary key,
  name text not null,
  constructor_args text not null,
  state text not null default 'waiting' check (state in ('waiting', 'verified', 'given_up')),
  attempt integer not null default 0,
  last_error text,
  next_run_at timestamptz not null default now()
);

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table launch_steps (
  id text primary key,
  state text not null check (state in ('pending', 'running', 'done', 'waiting', 'needs_agent')),
  attempt integer not null default 0,
  detail jsonb not null default '{}',
  started_at timestamptz,
  finished_at timestamptz
);

create table ops_runs (
  id bigint primary key generated always as identity,
  command text not null,
  commit text not null,
  passed boolean,
  summary jsonb not null default '{}',
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on ops_runs (command, started_at);

create table heartbeats (
  service text primary key,
  version text not null,
  detail jsonb not null,
  at timestamptz not null default now()
);

-- ---------------------------------------------------------------- attester

-- The attester's own copy of what it reads from its own RPC. The table names are
-- the same, and its connection looks in this schema first.
create schema attester;
create table attester.chain_cursors (like public.chain_cursors including all);
create table attester.token_transfers (like public.token_transfers including all);
create table attester.balance_checkpoints (like public.balance_checkpoints including all);
create table attester.outbox_txs (like public.outbox_txs including all);
create table attester.heartbeats (like public.heartbeats including all);
create table attester.known_distributors (
  address text primary key,
  asset text not null,
  created_block bigint not null
);
create table attester.reviews (
  distributor text not null,
  epoch_id integer not null,
  data_hash text not null,
  attempt integer not null,
  verdict text not null check (verdict in ('attested', 'rechecking', 'cancelled')),
  checks jsonb not null,                        -- [{ "id": "A1", "passed": true, "detail": "…" }]
  engine_sha256 text not null,
  checked_at timestamptz not null default now(),
  primary key (distributor, epoch_id)
);

-- ------------------------------------------------------------------ rights

grant usage on schema public to azara_app, azara_attester;
grant select, insert, update, delete on all tables in schema public to azara_app;
grant usage on all sequences in schema public to azara_app;

grant usage on schema attester to azara_app, azara_attester;
grant select, insert, update, delete on all tables in schema attester to azara_attester;
grant usage on all sequences in schema attester to azara_attester;
grant select on attester.reviews, attester.heartbeats, attester.outbox_txs to azara_app;

-- All the attester takes from the other services. It checks both against their hashes.
grant select on public.ledgers, public.policies to azara_attester;

-- Every service checks the version before it starts.
grant select on public.schema_migrations to azara_app, azara_attester;
