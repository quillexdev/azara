//! Weighs every account by the balance it holds over the blocks of the window, as
//! docs/04 section 3 defines it.

use crate::Failure;
use crate::parse::{Address, Ledger, Row, ZERO_ADDRESS};
use crate::u256::U256;

#[derive(Debug, PartialEq, Eq)]
pub struct Weighted {
    pub account: Address,
    pub weight: U256,
}

/// What is known of an account while the rows are read.
struct Holder {
    account: Address,
    balance: U256,
    /// The opening balance and everything received, each times the number of blocks
    /// in the window during which it was held.
    gained: U256,
    /// Everything sent, each times the number of blocks that were left.
    lost: U256,
}

/// Reads the body to its end and returns every account that takes part, in rising
/// order. The first mistake in the file is the one that is returned, whether it is
/// in the text of a row or in a balance.
pub fn weigh(ledger: &Ledger) -> Result<Vec<Weighted>, Failure> {
    let header = &ledger.header;
    let window = header
        .end_block
        .checked_sub(header.start_block)
        .ok_or(Failure::BadWindow)?;
    let mut holders = list_holders(ledger);
    let mut excluded = Vec::new();

    let mut rows = ledger.rows();
    while let Some(row) = rows.next_row()? {
        match row {
            Row::Excluded { account } => excluded.push(account),
            Row::Opening { account, balance } => {
                let holder = holder_of(&mut holders, account);
                holder.balance = balance;
                holder.gained = balance.checked_mul(window).ok_or(Failure::Overflow)?;
            }
            Row::Transfer {
                block,
                from,
                to,
                amount,
            } => {
                let left = header
                    .end_block
                    .checked_sub(block)
                    .ok_or(Failure::BadOrder)?;
                let weight = amount.checked_mul(left).ok_or(Failure::Overflow)?;
                if from != ZERO_ADDRESS {
                    let sender = holder_of(&mut holders, from);
                    sender.balance = sender
                        .balance
                        .checked_sub(amount)
                        .ok_or(Failure::NegativeBalance)?;
                    sender.lost = sender.lost.checked_add(weight).ok_or(Failure::Overflow)?;
                }
                if to != ZERO_ADDRESS {
                    let receiver = holder_of(&mut holders, to);
                    receiver.balance = receiver
                        .balance
                        .checked_add(amount)
                        .ok_or(Failure::Overflow)?;
                    receiver.gained = receiver
                        .gained
                        .checked_add(weight)
                        .ok_or(Failure::Overflow)?;
                }
            }
            Row::Share { account, share } => holder_of(&mut holders, account).gained = share,
        }
    }

    let mut weights = Vec::new();
    for holder in &holders {
        let account = holder.account;
        // The distributor and the zero address never receive a payout, whatever the
        // policy says. The other excluded accounts were read in rising order.
        let left_out = account == ZERO_ADDRESS
            || account == header.distributor
            || excluded.binary_search(&account).is_ok();
        // Nobody can send more than they hold, so this is never below zero.
        let weight = holder
            .gained
            .checked_sub(holder.lost)
            .unwrap_or(U256::ZERO);
        if !left_out && !weight.is_zero() {
            weights.push(Weighted { account, weight });
        }
    }
    Ok(weights)
}

/// Every account in the body, sorted and with nothing in it yet. Adding them to a
/// sorted list one at a time would take minutes for 100,000 accounts, because each
/// one moves half of the list.
fn list_holders(ledger: &Ledger) -> Vec<Holder> {
    let mut accounts = Vec::new();
    let mut rows = ledger.rows();
    // This stops at the first row that cannot be read. So does `weigh`, and there
    // the mistake is reported.
    while let Ok(Some(row)) = rows.next_row() {
        match row {
            Row::Excluded { .. } => {}
            Row::Opening { account, .. } | Row::Share { account, .. } => accounts.push(account),
            Row::Transfer { from, to, .. } => {
                accounts.push(from);
                accounts.push(to);
            }
        }
    }
    accounts.sort_unstable();
    accounts.dedup();

    let mut holders = Vec::with_capacity(accounts.len());
    for account in accounts {
        holders.push(empty_holder(account));
    }
    holders
}

fn empty_holder(account: Address) -> Holder {
    Holder {
        account,
        balance: U256::ZERO,
        gained: U256::ZERO,
        lost: U256::ZERO,
    }
}

/// `list_holders` has already made a place for every account, so nothing is ever
/// inserted here. The answer would be right without it as well, only slow.
fn holder_of(holders: &mut Vec<Holder>, account: Address) -> &mut Holder {
    let position = match holders.binary_search_by(|holder| holder.account.cmp(&account)) {
        Ok(position) => position,
        Err(position) => {
            holders.insert(position, empty_holder(account));
            position
        }
    };
    &mut holders[position]
}

#[cfg(test)]
mod tests {
    use super::{Weighted, holder_of, weigh};
    use crate::Failure;
    use crate::parse::{Address, Ledger};
    use crate::testing::Random;
    use crate::u256::U256;

    fn account(last: u8) -> Address {
        let mut address = [0; 20];
        address[19] = last;
        address
    }

    fn name(last: usize) -> String {
        format!("0x{last:040x}")
    }

    /// The distributor is account 9.
    fn holders_ledger(window: &str, body: &str) -> String {
        format!(
            "azara-ledger,1\nchain,1\ndistributor,{}\nepoch,1\npolicy,0x{}\nmode,holders-twab\n\
             token,{}\nperiod,1,2\nwindow,{window}\npool,1\nmin,0\n{body}end,{}\n",
            name(9),
            "1".repeat(64),
            name(8),
            body.lines().count(),
        )
    }

    fn weights_of(text: &str) -> Result<Vec<Weighted>, Failure> {
        weigh(&Ledger::open(text.as_bytes()).expect("the header is correct"))
    }

    /// docs/04 defines a weight as the sum of the balances at the end of every
    /// block. The engine uses a formula, so this test adds the balances up.
    #[test]
    fn a_weight_is_the_sum_of_the_balances_after_every_block() {
        const ACCOUNTS: usize = 6;
        let mut random = Random::new(3);
        for _ in 0..5_000 {
            let start = random.below(100);
            let end = start + 1 + random.below(40);
            let mut balances = [0; ACCOUNTS];
            let mut body = String::new();
            for (holder, balance) in balances.iter_mut().enumerate().skip(1) {
                *balance = random.below(3) * random.below(1_000);
                if *balance > 0 {
                    body += &format!("o,{},{balance}\n", name(holder));
                }
            }
            // Account 0 is the zero address: it creates and destroys tokens.
            let mut sums = [0; ACCOUNTS];
            for block in start..end {
                for _ in 0..random.below(3) {
                    let from = random.below(6) as usize;
                    let to = random.below(6) as usize;
                    let held = if from == 0 { 1_000 } else { balances[from] };
                    let amount = random.below(held + 1);
                    if from == to || amount == 0 {
                        continue;
                    }
                    if from != 0 {
                        balances[from] -= amount;
                    }
                    if to != 0 {
                        balances[to] += amount;
                    }
                    body += &format!("t,{block},{},{},{amount}\n", name(from), name(to));
                }
                for holder in 1..ACCOUNTS {
                    sums[holder] += balances[holder];
                }
            }

            let mut expected = Vec::new();
            for (holder, sum) in sums.into_iter().enumerate() {
                if sum > 0 {
                    expected.push(Weighted {
                        account: account(holder as u8),
                        weight: U256::from(sum),
                    });
                }
            }
            let text = holders_ledger(&format!("{start},{end}"), &body);
            assert_eq!(weights_of(&text), Ok(expected), "{text}");
        }
    }

    #[test]
    fn leaves_out_excluded_accounts_and_the_distributor() {
        let body = format!(
            "x,{}\nx,{}\no,{},5\no,{},5\no,{},5\no,{},5\n",
            name(2),
            name(4),
            name(2),
            name(3),
            name(4),
            name(9),
        );
        let expected = Weighted {
            account: account(3),
            weight: U256::from(50),
        };
        assert_eq!(
            weights_of(&holders_ledger("10,20", &body)),
            Ok(vec![expected])
        );
    }

    #[test]
    fn reports_the_first_mistake_in_the_file() {
        let overdrawn = format!("t,10,{},{},1\n", name(1), name(2));
        let unreadable = "t,10\n";
        let first = holders_ledger("10,20", &format!("{overdrawn}{unreadable}"));
        assert_eq!(weights_of(&first), Err(Failure::NegativeBalance));
        let second = holders_ledger("10,20", &format!("{unreadable}{overdrawn}"));
        assert_eq!(weights_of(&second), Err(Failure::BadLine));
    }

    #[test]
    fn finds_every_holder_in_order() {
        let mut holders = Vec::new();
        for last in [5, 1, 9, 5, 3, 1] {
            let holder = holder_of(&mut holders, account(last));
            holder.balance = holder
                .balance
                .checked_add(U256::from(1))
                .expect("a small number");
        }
        let mut found = Vec::new();
        for holder in &holders {
            found.push((holder.account[19], holder.balance));
        }
        let (one, two) = (U256::from(1), U256::from(2));
        assert_eq!(found, [(1, two), (3, one), (5, two), (9, one)]);
    }
}
