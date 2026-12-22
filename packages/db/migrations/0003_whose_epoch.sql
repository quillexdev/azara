-- Tells the services which epochs were made with their keys, also when somebody else used those.

-- When the attester saw itself named by a distributor again, as a block time. 0 while it has never
-- seen it name another attester, null while it does. An epoch that was confirmed before that is not ours.
alter table attester.known_distributors add column ours_since bigint default 0;

-- Every round, the publisher looks up the transaction of each epoch that its key has proposed.
create index on outbox_txs (tx_hash);
