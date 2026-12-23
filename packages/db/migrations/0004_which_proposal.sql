-- A verdict counts for one proposal only. After a reorganisation, an epoch can come back with the same
-- ledger and another root or total, and the attester must not confirm that because of an older verdict.

-- The hash of everything that the contract stores about the proposal. Empty in older records, which
-- therefore count for nothing: what they say is checked again.
alter table attester.reviews add column proposal text not null default '';
alter table attester.reviews alter column proposal drop default;
