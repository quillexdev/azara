-- What strangers write into a contract must never stop the services that read it.

-- The publisher of a distributor chooses these two, and the contract takes any 64 bits.
alter table epochs alter column start_block type numeric(20, 0);
alter table epochs alter column end_block type numeric(20, 0);

-- After a reorganisation, the event of one distributor can stand where that of another was.
-- Each distributor is brought up to date on its own, so for a moment both are stored.
alter table chain_events drop constraint chain_events_pkey;
alter table chain_events add primary key (block_number, log_index, block_hash);
alter table fundings drop constraint fundings_pkey;
alter table fundings add primary key (distributor, block_number, log_index);
drop index fundings_distributor_block_number_log_index_idx;

-- Transfers before this block were replaced by the balances that they add up to.
alter table chain_cursors add column summed_up_to bigint;
alter table attester.chain_cursors add column summed_up_to bigint;

-- Where the first transfer of a token is. The attester may start there, instead of reading the
-- whole chain through an RPC that would need hours for that. A wrong block costs it time, but it
-- can't mislead it: without the first transfers, no balances add up to the total supply.
alter table chain_cursors add column first_transfer bigint;
alter table attester.chain_cursors add column first_transfer bigint;
grant select on public.chain_cursors to azara_attester;

-- A token can report any amounts, so what they add up to has no limit.
alter table balance_checkpoints alter column balance type numeric;
alter table attester.balance_checkpoints alter column balance type numeric;
